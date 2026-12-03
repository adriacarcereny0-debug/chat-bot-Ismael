import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, closeDb } from "@/lib/db";
import { redis } from "@/lib/redis";
import { closeQueues } from "@/queue/queues";
import { setProviderFactory } from "@/ai/providers";
import { resetDb, seedOrg } from "../helpers/db";
import { fakeGraph } from "../helpers/whatsapp";
import { calls, useFakeLLM } from "../helpers/fake-llm";
import { conversationFor, drainWebhooks, outMessages, receive, respond } from "../helpers/pipeline";
import { intakeWhatsAppWebhook } from "@/server/webhook-intake";
import { processConversation } from "@/server/conversation-processor";
import { sendPending } from "@/server/outbound";
import { queueMessage } from "@/server/messaging";
import { executeTool, type ToolContext } from "@/ai/tools";
import { vi } from "vitest";
vi.mock("server-only", () => ({}));
import { conversationDetail, listConversations } from "@/server/queries/inbox";
import { resetSandbox, sandboxTranscript, simulateInbound } from "@/server/simulator";

const CUSTOMER = "34622222222";
let seed: Awaited<ReturnType<typeof seedOrg>>;

afterAll(async () => {
  setProviderFactory(null);
  await closeQueues();
  await redis().quit();
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  seed = await seedOrg();
});

async function queueAi(conversationId: string, body: string) {
  return queueMessage({ orgId: seed.orgId, conversationId, sender: "ai", body });
}

describe("bajas: nunca se envía nada automático después", () => {
  it("ráfaga «hola» + «baja»: la IA no responde al «hola» y sólo sale la confirmación de baja", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "¡Hola! ¿Qué buscas?" }));
    await receive(CUSTOMER, ["hola", "baja"]);
    const r = await respond(CUSTOMER);
    expect(r.status).toBe("opted_out");
    expect(calls).toHaveLength(0);
    expect(graph.sent.map((m) => m.text)).toEqual([expect.stringContaining("no te enviaremos más mensajes comerciales")]);
  });

  it("un mensaje de IA en cola antes de la baja se cancela en la puerta de envío", async () => {
    const graph = fakeGraph();
    await receive(CUSTOMER, "info del sofá");
    const conv = await conversationFor(CUSTOMER);
    await db()`update messages set processed_at = now() where conversation_id = ${conv.id}`;
    const id = await queueAi(conv.id, "Te cuento del sofá…");
    await db()`update customers set opted_out_at = now()`;
    await sendPending(conv.id);
    expect(graph.sent).toHaveLength(0);
    const [m] = await db()`select status, error from messages where id = ${id}`;
    expect(m.status).toBe("cancelled");
    expect(m.error).toMatch(/baja/);
  });

  it("si el cliente vuelve a escribir después de la baja, se le atiende (servicio, no comercial)", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "Claro, te ayudo con tu pedido." }));
    await receive(CUSTOMER, "baja");
    await sendPending((await conversationFor(CUSTOMER)).id);
    await new Promise((r) => setTimeout(r, 1100)); // marca de tiempo de WhatsApp con resolución de segundos
    await receive(CUSTOMER, "¿dónde está mi pedido?");
    const r = await respond(CUSTOMER);
    expect(r.status).toBe("auto");
    expect(graph.sent.at(-1)?.text).toBe("Claro, te ayudo con tu pedido.");
  });
});

describe("intervención humana: la IA nunca se cruza con un vendedor", () => {
  it("mensajes de IA en cola se cancelan si una persona toma la conversación", async () => {
    const graph = fakeGraph();
    await receive(CUSTOMER, "hola");
    const conv = await conversationFor(CUSTOMER);
    const id = await queueAi(conv.id, "Respuesta de la IA");
    await new Promise((r) => setTimeout(r, 20));
    await db()`update conversations set mode = 'manual' where id = ${conv.id}`;
    await sendPending(conv.id);
    expect(graph.sent).toHaveLength(0);
    expect((await db()`select status from messages where id = ${id}`)[0].status).toBe("cancelled");
  });

  it("el aviso de traspaso generado junto al cambio a manual sí se envía", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "no debería usarse" }));
    await receive(CUSTOMER, "quiero hablar con una persona");
    await respond(CUSTOMER);
    expect(calls).toHaveLength(0);
    expect(graph.sent).toHaveLength(1);
    expect(graph.sent[0].text).toMatch(/compañero/);
  });

  it("eco desde el móvil (coexistencia) cancela lo que la IA tenía en cola", async () => {
    const graph = fakeGraph();
    await receive(CUSTOMER, "hola");
    const conv = await conversationFor(CUSTOMER);
    const id = await queueAi(conv.id, "Respuesta de la IA");
    await intakeWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [{ id: "WABA1", changes: [{ field: "smb_message_echoes", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "1111111111", display_phone_number: "34600000000" }, message_echoes: [{ from: "34600000000", to: CUSTOMER, id: "wamid.ECHO-S1", timestamp: String(Math.floor(Date.now() / 1000) + 1), type: "text", text: { body: "Te atiendo yo" } }] } }] }],
    });
    await drainWebhooks();
    await sendPending(conv.id);
    expect(graph.sent).toHaveLength(0);
    expect((await db()`select status from messages where id = ${id}`)[0].status).toBe("cancelled");
  });

  it("las automatizaciones nunca envían en una conversación manual, aunque ya estén en cola", async () => {
    const graph = fakeGraph();
    await receive(CUSTOMER, "hola");
    const conv = await conversationFor(CUSTOMER);
    await db()`update conversations set mode = 'manual' where id = ${conv.id}`;
    await queueMessage({ orgId: seed.orgId, conversationId: conv.id, sender: "automation", body: "¿Pudiste pensarlo?" });
    await sendPending(conv.id);
    expect(graph.sent).toHaveLength(0);
  });
});

describe("parada de emergencia y modo prueba", () => {
  it("con la IA detenida no se llama al modelo, se cancela lo automático y pasa a humano", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "no" }));
    await receive(CUSTOMER, "hola, busco un canapé");
    const conv = await conversationFor(CUSTOMER);
    const id = await queueAi(conv.id, "pendiente de antes");
    await db()`update organizations set ai_enabled = false where id = ${seed.orgId}`;
    const r = await respond(CUSTOMER);
    expect(r.status).toBe("ai_disabled");
    expect(calls).toHaveLength(0);
    expect(graph.sent).toHaveLength(0);
    expect((await db()`select status from messages where id = ${id}`)[0].status).toBe("cancelled");
    const [c] = await db()`select mode, handoff_reason from conversations where id = ${conv.id}`;
    expect(c).toMatchObject({ mode: "manual", handoff_reason: "ai_disabled" });
  });

  it("parada global de plataforma", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "no" }));
    await db()`insert into platform_flags(key, value) values ('ai_enabled', 'false'::jsonb) on conflict (key) do update set value = excluded.value`;
    try {
      await receive(CUSTOMER, "hola");
      expect((await respond(CUSTOMER)).status).toBe("ai_disabled");
      expect(graph.sent).toHaveLength(0);
    } finally {
      await db()`update platform_flags set value = 'true'::jsonb where key = 'ai_enabled'`;
    }
  });

  it("modo prueba: se simula para clientes reales y sólo se envía a los números de prueba", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "Respuesta" }));
    await db()`update organizations set test_mode = true, test_numbers = ${["34699999999"]} where id = ${seed.orgId}`;
    await receive(CUSTOMER, "hola");
    await respond(CUSTOMER);
    expect(graph.sent).toHaveLength(0);
    const out = await outMessages((await conversationFor(CUSTOMER)).id);
    expect(out[0].status).toBe("simulated");

    await receive("34699999999", "hola");
    await respond("34699999999");
    expect(graph.sent).toHaveLength(1);
    expect(graph.sent[0].to).toBe("34699999999");
  });
});

describe("límites de gasto", () => {
  it("límite diario alcanzado: no se llama al modelo, pasa a humano y avisa una sola vez", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "no" }));
    await db()`update organizations set ai_daily_budget_cents = 100 where id = ${seed.orgId}`;
    await db()`insert into usage_events(org_id, kind, provider, model, cost_micros) values (${seed.orgId}, 'llm', 'anthropic', 'claude-sonnet-5-5', 1500000)`;
    await receive(CUSTOMER, "hola");
    expect((await respond(CUSTOMER)).status).toBe("budget_exceeded");
    await receive("34633333333", "hola");
    expect((await respond("34633333333")).status).toBe("budget_exceeded");
    expect(calls).toHaveLength(0);
    const n = await db()`select 1 from notifications where org_id = ${seed.orgId} and kind = 'budget_exceeded'`;
    expect(n).toHaveLength(1);
  });

  it("un modelo sin tarifa conocida no cuenta como gratis", async () => {
    const { llmCostMicros } = await import("@/server/usage");
    expect(llmCostMicros("modelo-desconocido", 1_000_000, 0, 0)).toBeGreaterThan(0);
    expect(llmCostMicros("claude-sonnet-5-5-20261001", 1_000_000, 0, 0)).toBe(2_000_000);
  });
});

describe("enrutado de modelos y respuestas directas", () => {
  it("saludo inicial: respuesta directa sin IA, identificándose como asistente virtual", async () => {
    await db()`update ai_settings set direct_answers = true where org_id = ${seed.orgId}`;
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "no" }));
    await receive(CUSTOMER, "¡Hola!");
    const r = await respond(CUSTOMER);
    expect(r.status).toBe("direct:greeting");
    expect(calls).toHaveLength(0);
    expect(graph.sent[0].text).toMatch(/asistente virtual/);
    const [u] = await db()`select tier, cost_micros from usage_events where org_id = ${seed.orgId}`;
    expect(u).toMatchObject({ tier: "direct" });
    expect(Number(u.cost_micros)).toBe(0);
  });

  it("negociación usa el modelo avanzado; una consulta normal, el intermedio; un horario, el económico", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "Te cuento." }));
    await receive(CUSTOMER, "busco un canapé de 150");
    await respond(CUSTOMER);
    expect(calls.at(-1)!.config.model).toBe("claude-sonnet-5-5");
    await receive(CUSTOMER, "¿me haces descuento si me llevo dos?");
    await respond(CUSTOMER);
    expect(calls.at(-1)!.config.model).toBe("claude-opus-5-5");
    await receive("34644444444", "¿cuál es vuestro horario?");
    await respond("34644444444");
    expect(calls.at(-1)!.config.model).toBe("claude-haiku-5-5");
  });

  it("si la guarda bloquea al modelo intermedio, se repite con el avanzado antes de molestar a un humano", async () => {
    const graph = fakeGraph();
    useFakeLLM((s) => (s.config.model === "claude-opus-5-5" ? { text: "Te paso las opciones disponibles." } : { text: "Te lo dejo en 99 €" }));
    await receive(CUSTOMER, "busco un canapé de 150");
    const r = await respond(CUSTOMER);
    expect(r.status).toBe("auto");
    expect(graph.sent.at(-1)?.text).toBe("Te paso las opciones disponibles.");
    const [m] = await db()`select ai_meta from messages where direction = 'out' order by created_at desc limit 1`;
    expect(m.ai_meta).toMatchObject({ tier: "advanced", escalated: true });
  });

  it("enrutado desactivado: siempre el modelo configurado", async () => {
    await db()`update ai_settings set routing_enabled = false, model = 'claude-opus-5-5' where org_id = ${seed.orgId}`;
    fakeGraph();
    useFakeLLM(() => ({ text: "ok" }));
    await receive(CUSTOMER, "¿cuál es vuestro horario?");
    await respond(CUSTOMER);
    expect(calls.at(-1)!.config.model).toBe("claude-opus-5-5");
  });
});

describe("aislamiento entre empresas", () => {
  it("las herramientas de la IA no ven productos, clientes ni pedidos de otra empresa", async () => {
    const other = await seedOrg({ name: "Otra tienda", phoneNumberId: "2222222222" });
    const ctx = {
      orgId: seed.orgId,
      conversationId: crypto.randomUUID(),
      customerId: crypto.randomUUID(),
      mode: "auto",
      settings: (await db()`select * from ai_settings where org_id = ${seed.orgId}`)[0],
      org: (await db()`select * from organizations where id = ${seed.orgId}`)[0],
      state: {},
      media: [],
      handoff: null,
      customerPatch: {},
      verifiedAmounts: new Set(),
      verifiedText: [],
      latestCustomerText: "",
    } as unknown as ToolContext;
    const r = await executeTool("get_product_details", { product_id: other.products.p1 }, ctx);
    expect(r.content).not.toContain("Canapé abatible Roble");
    const s = await executeTool("search_products", { query: "canapé" }, ctx);
    expect(s.content).not.toContain(other.products.p1);
  });

  it("el panel no abre conversaciones de otra empresa aunque se conozca el id", async () => {
    fakeGraph();
    const other = await seedOrg({ name: "Otra tienda", phoneNumberId: "2222222222" });
    await receive(CUSTOMER, "hola", { phoneNumberId: "2222222222" });
    const conv = await conversationFor(CUSTOMER);
    expect(conv.org_id).toBe(other.orgId);
    expect(await conversationDetail(seed.orgId, conv.id)).toBeNull();
  });

  it("RLS: un usuario autenticado sólo lee filas de su empresa", async () => {
    fakeGraph();
    const other = await seedOrg({ name: "Otra tienda", phoneNumberId: "2222222222" });
    await receive(CUSTOMER, "hola", { phoneNumberId: "2222222222" });
    const sql = db();
    // Supabase concede select a "authenticated" por defecto; RLS es quien filtra
    await sql.unsafe("grant select on all tables in schema public to authenticated");
    const rows = await sql.begin(async (tx) => {
      await tx.unsafe("set local role authenticated");
      await tx`select set_config('request.jwt.claim.sub', ${seed.userId}, true)`;
      return {
        products: await tx`select org_id from products`,
        customers: await tx`select org_id from customers`,
        messages: await tx`select org_id from messages`,
        privateData: await tx`select * from product_private`.catch(() => "denegado"),
        credentials: await tx`select * from integration_credentials`.catch(() => "denegado"),
      };
    });
    expect(rows.products.length).toBeGreaterThan(0);
    expect(rows.products.every((p) => p.org_id === seed.orgId)).toBe(true);
    expect(rows.customers.some((c) => c.org_id === other.orgId)).toBe(false);
    expect(rows.messages.some((m) => m.org_id === other.orgId)).toBe(false);
    // Márgenes y credenciales: nunca legibles desde el cliente
    expect(Array.isArray(rows.privateData) ? rows.privateData.length : 0).toBe(0);
    expect(Array.isArray(rows.credentials) ? rows.credentials.length : 0).toBe(0);
  });

  it("todas las tablas públicas tienen RLS activado", async () => {
    const t = await db()`select tablename from pg_tables where schemaname = 'public' and not rowsecurity and tablename <> '_migrations'`;
    expect(t.map((r) => r.tablename)).toEqual([]);
  });
});

describe("simulador del panel", () => {
  it("usa el procesador real pero no envía nada a Meta, no crea pedidos y no aparece en la bandeja", async () => {
    await db()`delete from whatsapp_accounts where org_id = ${seed.orgId}`; // funciona antes de conectar WhatsApp
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "Tenemos varios canapés de 150. ¿Lo prefieres de madera o tapizado?" }));
    const r = await simulateInbound(seed.orgId, "busco un canapé de 150");
    expect(r.status).toBe("auto");
    expect(graph.sent).toHaveLength(0);
    const t = await sandboxTranscript(seed.orgId);
    expect(t.messages.map((m) => [m.direction, m.status])).toEqual([["in", "received"], ["out", "simulated"]]);
    expect(await listConversations(seed.orgId, seed.userId, "all", "")).toHaveLength(0);
    expect((await db()`select count(*)::int as n from notifications where org_id = ${seed.orgId}`)[0].n).toBe(0);

    await simulateInbound(seed.orgId, "quiero hablar con una persona");
    expect((await db()`select count(*)::int as n from notifications where org_id = ${seed.orgId}`)[0].n).toBe(0);
    await resetSandbox(seed.orgId);
    expect((await sandboxTranscript(seed.orgId)).messages).toHaveLength(0);
  });
});
