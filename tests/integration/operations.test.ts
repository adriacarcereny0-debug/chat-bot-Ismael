import { afterAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { db, closeDb } from "@/lib/db";
import { redis } from "@/lib/redis";
import { closeQueues } from "@/queue/queues";
import { setProviderFactory } from "@/ai/providers";
import { setOpenAIFetch } from "@/ai/media";
import { encrypt } from "@/lib/crypto";
import { processMedia } from "@/server/media-processor";
import { sendPending } from "@/server/outbound";
import { sweep } from "@/worker";
import { buildQuote, persistQuote, createOrderFromQuote, changeOrderStatus } from "@/domain/sales/orders";
import { scheduleAutomations, executeDueRuns } from "@/domain/automations/engine";
import { importProducts, parseFile } from "@/domain/catalog/import";
import { createApiKey } from "@/server/api-keys";
import { resetDb, seedOrg } from "../helpers/db";
import { fakeGraph, inboundPayload, sign } from "../helpers/whatsapp";
import { calls, useFakeLLM } from "../helpers/fake-llm";
import { conversationFor, drainWebhooks, outMessages, receive, respond } from "../helpers/pipeline";
import { POST as waPOST, GET as waGET } from "@/app/api/webhooks/whatsapp/route";
import { POST as stripePOST } from "@/app/api/webhooks/stripe/route";
import { GET as productsGET, POST as productsPOST } from "@/app/api/v1/products/route";

const CUSTOMER = "34622222222";
let seed: Awaited<ReturnType<typeof seedOrg>>;

afterAll(async () => {
  setProviderFactory(null);
  setOpenAIFetch(null);
  await closeQueues();
  await redis().quit();
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
  seed = await seedOrg();
});

describe("webhook HTTP de Meta", () => {
  it("verifica el token de suscripción", async () => {
    const ok = await waGET(new Request("https://app.test/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=123"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("123");
    const bad = await waGET(new Request("https://app.test/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=123"));
    expect(bad.status).toBe(403);
  });

  it("rechaza firmas inválidas y acepta las válidas (idempotente)", async () => {
    const raw = JSON.stringify(inboundPayload(CUSTOMER, "hola").body);
    const bad = await waPOST(new Request("https://app.test/api/webhooks/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=deadbeef" } }));
    expect(bad.status).toBe(401);
    for (let i = 0; i < 3; i++) {
      const ok = await waPOST(new Request("https://app.test/api/webhooks/whatsapp", { method: "POST", body: raw, headers: { "x-hub-signature-256": sign(raw) } }));
      expect(ok.status).toBe(200);
    }
    const [{ n }] = await db()`select count(*)::int n from webhook_events where source = 'whatsapp'`;
    expect(n).toBe(1);
  });

  it("estados de entrega sólo avanzan y registran el coste de WhatsApp", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "¡Hola!" }));
    await receive(CUSTOMER, "hola");
    const { conversationId } = await respond(CUSTOMER);
    const [out] = await outMessages(conversationId);
    const status = (s: string, ts: number) => ({
      object: "whatsapp_business_account",
      entry: [{ id: "WABA1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "1111111111", display_phone_number: "1" }, statuses: [{ id: out.wa_message_id, status: s, timestamp: String(ts), recipient_id: CUSTOMER, pricing: { billable: true, pricing_model: "PMP", category: "utility", type: "regular" } }] } }] }],
    });
    const t = Math.floor(Date.now() / 1000);
    const { intakeWhatsAppWebhook } = await import("@/server/webhook-intake");
    await intakeWhatsAppWebhook(status("read", t + 2));
    await intakeWhatsAppWebhook(status("delivered", t + 1)); // llega desordenado
    await drainWebhooks();
    const [m] = await db()`select status from messages where id = ${out.id}`;
    expect(m.status).toBe("read");
  });
});

describe("notas de voz e imágenes", () => {
  it("transcribe el audio y la IA responde al contenido hablado", async () => {
    const graph = fakeGraph();
    await db()`insert into integration_credentials(org_id, provider, data_enc, hint) values (${seed.orgId}, 'openai', ${encrypt(JSON.stringify({ apiKey: "sk-test" }))}, 'sk-…test')`;
    setOpenAIFetch(async (url) => {
      expect(String(url)).toContain("/audio/transcriptions");
      return Response.json({ text: "Hola, quería saber si tenéis colchones de 150" });
    });
    useFakeLLM((s) => ({ text: s.customerText.includes("colchones de 150") ? "Sí, tenemos el Colchón Viscoelástico Confort." : "¿Perdona?" }));
    await receive(CUSTOMER, "", { type: "audio", media: { id: "MEDIA_1", mime_type: "audio/ogg; codecs=opus", voice: true } });
    const [msg] = await db()`select * from messages where direction = 'in'`;
    expect(msg.type).toBe("audio");
    expect(msg.media.status).toBe("pending");
    await processMedia(msg.id);
    const [after] = await db()`select * from messages where id = ${msg.id}`;
    expect(after.transcript).toContain("colchones de 150");
    await respond(CUSTOMER);
    expect(graph.sent[0].text).toContain("Colchón Viscoelástico");
    const [u] = await db()`select * from usage_events where kind = 'transcription'`;
    expect(Number(u.cost_micros)).toBeGreaterThan(0);
  });

  it("si el audio aún se procesa, la respuesta espera", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "x" }));
    await receive(CUSTOMER, "", { type: "audio", media: { id: "MEDIA_2", mime_type: "audio/ogg" } });
    const conv = await conversationFor(CUSTOMER);
    const { processConversation } = await import("@/server/conversation-processor");
    await expect(processConversation(conv.id)).rejects.toMatchObject({ name: "RetryLater" });
    expect(calls).toHaveLength(0);
  });
});

describe("recuperación tras reinicios", () => {
  it("el barrido re-encola eventos y conversaciones perdidas y no reenvía envíos inciertos", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "hola" }));
    // Evento persistido pero nunca procesado (Redis caído)
    const p = inboundPayload(CUSTOMER, "hola");
    const { intakeWhatsAppWebhook } = await import("@/server/webhook-intake");
    await intakeWhatsAppWebhook(p.body);
    await db()`update webhook_events set received_at = now() - interval '5 minutes'`;
    await drainWebhooks();
    const conv = await conversationFor(CUSTOMER);
    await db()`update messages set created_at = now() - interval '3 minutes' where direction = 'in'`;
    // Mensaje que quedó "enviando" cuando el proceso murió
    await db()`insert into messages(org_id, conversation_id, direction, sender, type, body, status, status_updated_at)
      values (${seed.orgId}, ${conv.id}, 'out', 'ai', 'text', 'en vuelo', 'sending', now() - interval '10 minutes')`;
    const r = await sweep();
    expect(r.conversations).toBe(1);
    expect(r.stuckSending).toBe(1);
    const [stuck] = await db()`select status from messages where body = 'en vuelo'`;
    expect(stuck.status).toBe("failed");
    const [n] = await db()`select * from notifications where kind = 'send_uncertain'`;
    expect(n).toBeTruthy();
  });
});

describe("logística y pedidos", () => {
  const items = () => [{ productId: seed.products.p1, variantId: null, quantity: 1 }];

  it("calcula subida a domicilio sin ascensor y pide datos que faltan", async () => {
    const noFloor = await buildQuote(seed.orgId, items(), { postalCode: "28013", deliveryType: "upstairs", assembly: false });
    expect(noFloor.ok).toBe(false);
    const noElevator = await buildQuote(seed.orgId, items(), { postalCode: "28013", deliveryType: "upstairs", floor: 3, assembly: false });
    expect(noElevator.ok).toBe(false);
    const q = await buildQuote(seed.orgId, items(), { postalCode: "28013", deliveryType: "upstairs", floor: 3, hasElevator: false, assembly: true });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    // 3500 portes + 2000 subida + 3×1000 plantas + montaje del producto 2500
    expect(q.quote.shipping.shippingCents).toBe(3500);
    expect(q.quote.shippingCents).toBe(3500 + 5000);
    expect(q.quote.shipping.upstairsCents).toBe(5000);
    expect(q.quote.assemblyCents).toBe(2500);
    expect(q.quote.totalCents).toBe(27900 + 3500 + 5000 + 2500);
    const far = await buildQuote(seed.orgId, items(), { postalCode: "08001", deliveryType: "street", assembly: false });
    expect(far.ok).toBe(false);
  });

  it("no permite vender sin stock aunque lo pida la IA", async () => {
    const q = await buildQuote(seed.orgId, [{ productId: seed.products.p4, variantId: null, quantity: 1 }], { postalCode: "28013", deliveryType: "street", assembly: false });
    expect(q.ok).toBe(false);
  });

  it("franjas de entrega: no se sobre-reservan con pedidos simultáneos", async () => {
    const conv = await (async () => {
      fakeGraph();
      useFakeLLM(() => ({ text: "ok" }));
      await receive(CUSTOMER, "hola");
      return conversationFor(CUSTOMER);
    })();
    const [slot] = await db()`select id from delivery_slots where capacity = 1`;
    const make = async () => {
      const b = await buildQuote(seed.orgId, items(), { postalCode: "28013", deliveryType: "street", assembly: false });
      if (!b.ok) throw new Error("quote");
      const { id: qid } = await persistQuote(seed.orgId, { customerId: conv.customer_id, conversationId: conv.id, quote: b.quote, delivery: { postalCode: "28013", deliveryType: "street", assembly: false }, byAi: true });
      return createOrderFromQuote(seed.orgId, qid, {
        address: { recipientName: "Ana", line1: "Calle 1", city: "Madrid", postalCode: "28013", province: null, floor: null, hasElevator: null, notes: null },
        slotId: slot.id,
        requireConfirmation: true,
        byAi: true,
      });
    };
    const res = await Promise.all([make(), make(), make()]);
    expect(res.every((r) => r.ok)).toBe(true);
    expect(res.filter((r) => r.ok && r.slotBooked)).toHaveLength(1);
    const [s] = await db()`select booked from delivery_slots where id = ${slot.id}`;
    expect(s.booked).toBe(1);
    const [p] = await db()`select stock from products where id = ${seed.products.p1}`;
    expect(p.stock).toBe(2);
  });

  it("cancelar un pedido repone stock; transiciones inválidas se rechazan", async () => {
    fakeGraph();
    useFakeLLM(() => ({ text: "ok" }));
    await receive(CUSTOMER, "hola");
    const conv = await conversationFor(CUSTOMER);
    const b = await buildQuote(seed.orgId, items(), { postalCode: "28013", deliveryType: "street", assembly: false });
    if (!b.ok) throw new Error("quote");
    const { id: qid } = await persistQuote(seed.orgId, { customerId: conv.customer_id, conversationId: conv.id, quote: b.quote, delivery: { postalCode: "28013", deliveryType: "street", assembly: false }, byAi: true });
    const o = await createOrderFromQuote(seed.orgId, qid, {
      address: { recipientName: "Ana", line1: "Calle 1", city: "Madrid", postalCode: "28013", province: null, floor: null, hasElevator: null, notes: null },
      slotId: null,
      requireConfirmation: true,
      byAi: true,
    });
    if (!o.ok) throw new Error(o.error);
    // Mismo presupuesto confirmado varias veces a la vez (doble clic, IA + panel): un único pedido y un único descuento de stock
    const again = await Promise.all([1, 2, 3, 4].map(() => createOrderFromQuote(seed.orgId, qid, { address: null, slotId: null, requireConfirmation: true, byAi: false })));
    expect(new Set(again.map((r) => (r.ok ? r.orderId : r.error)))).toEqual(new Set([o.orderId]));
    expect((await db()`select count(*)::int as n from orders where quote_id = ${qid}`)[0].n).toBe(1);
    await expect(changeOrderStatus(seed.orgId, o.orderId, "delivered")).rejects.toThrow();
    await changeOrderStatus(seed.orgId, o.orderId, "cancelled");
    const [p] = await db()`select stock from products where id = ${seed.products.p1}`;
    expect(p.stock).toBe(5);
  });
});

describe("pagos con Stripe", () => {
  it("confirma el pedido sólo si el importe coincide y es idempotente", async () => {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "ok" }));
    await receive(CUSTOMER, "hola");
    const conv = await conversationFor(CUSTOMER);
    const b = await buildQuote(seed.orgId, [{ productId: seed.products.p1, variantId: null, quantity: 1 }], { postalCode: "28013", deliveryType: "street", assembly: false });
    if (!b.ok) throw new Error("quote");
    const { id: qid } = await persistQuote(seed.orgId, { customerId: conv.customer_id, conversationId: conv.id, quote: b.quote, delivery: { postalCode: "28013", deliveryType: "street", assembly: false }, byAi: true });
    const o = await createOrderFromQuote(seed.orgId, qid, {
      address: { recipientName: "Ana", line1: "Calle 1", city: "Madrid", postalCode: "28013", province: null, floor: null, hasElevator: null, notes: null },
      slotId: null,
      requireConfirmation: false,
      byAi: true,
    });
    if (!o.ok) throw new Error(o.error);
    const [pay] = await db()`insert into payments(org_id, order_id, provider, amount_cents, stripe_session_id) values (${seed.orgId}, ${o.orderId}, 'stripe', ${o.totalCents}, 'cs_test_1') returning id`;
    const evt = (id: string, amount: number) =>
      JSON.stringify({ id, object: "event", type: "checkout.session.completed", data: { object: { id: "cs_test_1", object: "checkout.session", payment_status: "paid", amount_total: amount, payment_intent: "pi_1", metadata: { org_id: seed.orgId, payment_id: pay.id, order_id: o.orderId } } } });
    const post = (body: string) => stripePOST(new Request("https://app.test/api/webhooks/stripe", { method: "POST", body, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: body, secret: "whsec_test" }) } }));

    // Importe manipulado => no se confirma
    expect((await post(evt("evt_bad", 100))).status).toBe(200);
    let [ord] = await db()`select status from orders where id = ${o.orderId}`;
    expect(ord.status).not.toBe("paid");
    // Correcto (y duplicado)
    await post(evt("evt_ok", o.totalCents));
    await post(evt("evt_ok", o.totalCents));
    [ord] = await db()`select status from orders where id = ${o.orderId}`;
    expect(ord.status).toBe("paid");
    const invoices = await db()`select * from invoices where order_id = ${o.orderId}`;
    expect(invoices).toHaveLength(1);
    await sendPending(conv.id);
    expect(graph.sent.filter((m) => m.text?.includes("Pago recibido"))).toHaveLength(1);
    const badSig = await stripePOST(new Request("https://app.test/api/webhooks/stripe", { method: "POST", body: evt("evt_x", 1), headers: { "stripe-signature": "t=1,v1=bad" } }));
    expect(badSig.status).toBe(400);
  });
});

describe("automatizaciones de seguimiento", () => {
  async function setup(opts: { optOut?: boolean; manual?: boolean; consent?: boolean } = {}) {
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "¿Te ayudo con algo más?" }));
    await receive(CUSTOMER, "hola");
    const { conversationId } = await respond(CUSTOMER);
    await db()`update messages set created_at = created_at - interval '25 hours' where conversation_id = ${conversationId}`;
    await db()`update conversations set last_inbound_at = now() - interval '20 hours' where id = ${conversationId}`;
    if (opts.optOut) await db()`update customers set opted_out_at = now()`;
    if (opts.manual) await db()`update conversations set mode = 'manual'`;
    if (opts.consent) await db()`update customers set marketing_opt_in = true`;
    await db()`insert into automations(org_id, name, enabled, trigger, actions, quiet_hours, requires_marketing_consent)
      values (${seed.orgId}, 'Seguimiento', true, '{"event":"no_reply","delay_hours":24}', '[{"type":"send_message","text":"Hola {{nombre}}, ¿pudiste pensarlo?"}]', 'null', ${opts.consent !== undefined})`;
    return { graph, conversationId };
  }

  it("envía un único seguimiento y no repite", async () => {
    const { graph, conversationId } = await setup();
    expect(await scheduleAutomations()).toBe(1);
    expect(await scheduleAutomations()).toBe(0);
    const r = await executeDueRuns();
    expect(r.done).toBe(1);
    await sendPending(conversationId);
    const follow = graph.sent.filter((m) => m.text?.startsWith("Hola Cliente"));
    expect(follow).toHaveLength(1);
  });

  it("con marcas de tiempo empatadas el último mensaje se resuelve de forma determinista (causa del fallo intermitente)", async () => {
    const { conversationId } = await setup();
    // Empate exacto entre entrada y salida: antes Postgres podía devolver cualquiera de los dos
    await db()`update messages set created_at = date_trunc('second', now()) - interval '25 hours' where conversation_id = ${conversationId}`;
    for (let i = 0; i < 20; i++) expect(await scheduleAutomations()).toBe(0);
  });

  it("respeta bajas, intervención humana y consentimiento", async () => {
    await setup({ optOut: true });
    await scheduleAutomations();
    expect((await executeDueRuns()).skipped).toBe(1);

    await resetDb();
    seed = await seedOrg();
    await setup({ manual: true });
    await scheduleAutomations();
    expect((await executeDueRuns()).skipped).toBe(1);

    await resetDb();
    seed = await seedOrg();
    await setup({ consent: false });
    await db()`update customers set marketing_opt_in = false`;
    await scheduleAutomations();
    expect((await executeDueRuns()).skipped).toBe(1);
  });
});

describe("catálogo: importación y API", () => {
  it("importa CSV con cabeceras en español, variantes y datos privados", async () => {
    const csv = [
      "referencia;nombre;categoria;precio;precio_minimo;stock;ancho;largo;colores;referencia_padre;imagenes",
      "MESA-01;Mesa extensible Oslo;mesas;249,90;220;4;140;80;blanco|roble;;https://cdn.test/m1.jpg",
      "MESA-01-N;Mesa Oslo negra;mesas;259,90;;2;140;80;negro;MESA-01;",
      ";Fila sin referencia;mesas;10;;1;;;;;",
    ].join("\n");
    const rows = await parseFile(Buffer.from(csv), "catalogo.csv");
    const report = await importProducts(seed.orgId, rows);
    expect(report.created).toBeGreaterThanOrEqual(1);
    expect(report.errors.length).toBeGreaterThanOrEqual(1);
    const [p] = await db()`select * from products where reference = 'MESA-01'`;
    expect(p.price_cents).toBe(24990);
    const [priv] = await db()`select * from product_private where product_id = ${p.id}`;
    expect(priv.min_price_cents).toBe(22000);
    // Reimportar actualiza, no duplica
    await importProducts(seed.orgId, rows);
    const [{ n }] = await db()`select count(*)::int n from products where reference = 'MESA-01'`;
    expect(n).toBe(1);
  });

  it("API de catálogo con clave: autentica, valida y nunca devuelve campos privados", async () => {
    const key = await createApiKey(seed.orgId, "ERP", null);
    const unauth = await productsGET(new Request("https://app.test/api/v1/products"));
    expect(unauth.status).toBe(401);
    const res = await productsPOST(
      new Request("https://app.test/api/v1/products", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ products: [{ reference: "API-1", name: "Silla API", price: 49.9, min_price: 40, stock: 10, category: "sillas" }] }),
      }),
    );
    expect(res.status).toBe(200);
    const list = await productsGET(new Request("https://app.test/api/v1/products", { headers: { authorization: `Bearer ${key}` } }));
    const body = await list.text();
    expect(body).toContain("API-1");
    expect(body).not.toMatch(/min_price|cost/);
  });
});
