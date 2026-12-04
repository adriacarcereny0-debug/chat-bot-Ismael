import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Este archivo prueba el modo Vercel sin Redis (sin worker)
vi.hoisted(() => {
  delete process.env.REDIS_URL;
});

import { db, closeDb } from "@/lib/db";
import { redisEnabled } from "@/lib/env";
import { throttle, withLock } from "@/lib/redis";
import { runInlineNow } from "@/queue/queues";
import { rateLimit } from "@/server/rate-limit";
import { runScheduledTasks } from "@/server/sweep";
import { intakeWhatsAppWebhook } from "@/server/webhook-intake";
import { eventKey, parseWebhook } from "@/whatsapp/webhook";
import { setProviderFactory } from "@/ai/providers";
import { resetDb, seedOrg } from "../helpers/db";
import { fakeGraph, inboundPayload } from "../helpers/whatsapp";
import { calls, useFakeLLM } from "../helpers/fake-llm";

const CUSTOMER = "34622222222";

afterAll(async () => {
  setProviderFactory(null);
  await closeDb();
});

beforeEach(async () => {
  await resetDb();
});

describe("modo sin Redis (todo en Vercel)", () => {
  it("está activo sin REDIS_URL", () => {
    expect(redisEnabled()).toBe(false);
  });

  it("del webhook a la respuesta enviada, agrupando mensajes seguidos", async () => {
    await seedOrg();
    const graph = fakeGraph();
    useFakeLLM((s) => ({ text: `Recibido: ${s.customerText.split("\n").length} mensajes` }));
    await runInlineNow(async () => {
      await intakeWhatsAppWebhook(inboundPayload(CUSTOMER, "hola").body);
      await intakeWhatsAppWebhook(inboundPayload(CUSTOMER, "busco un sofá gris").body);
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].state.customerText).toContain("hola");
    expect(calls[0].state.customerText).toContain("sofá gris");
    expect(graph.sent).toHaveLength(1);
    const [{ n }] = await db()`select count(*)::int n from webhook_events where processed_at is null`;
    expect(n).toBe(0);
    const [{ pending }] = await db()`select count(*)::int pending from messages where direction = 'in' and processed_at is null`;
    expect(pending).toBe(0);
  }, 20_000);

  it("fuera de una petición el trabajo se lanza en segundo plano", async () => {
    await seedOrg();
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "¡Hola! ¿En qué te ayudo?" }));
    await intakeWhatsAppWebhook(inboundPayload(CUSTOMER, "hola").body);
    for (let i = 0; i < 40 && graph.sent.length === 0; i++) await new Promise((r) => setTimeout(r, 250));
    expect(graph.sent).toHaveLength(1);
  }, 20_000);

  it("el barrido recupera un aviso de Meta que se quedó sin procesar", async () => {
    await seedOrg();
    const graph = fakeGraph();
    useFakeLLM(() => ({ text: "¡Hola! ¿En qué te ayudo?" }));
    // Persistido pero nunca procesado (p. ej. la función se cortó antes de terminar)
    const [e] = parseWebhook(inboundPayload(CUSTOMER, "hola").body);
    await db()`insert into webhook_events(source, event_key, payload, received_at) values ('whatsapp', ${eventKey(e)}, ${db().json(e as never)}, now() - interval '2 minutes')`;
    await runInlineNow(runScheduledTasks);
    expect(graph.sent).toHaveLength(1);
  }, 20_000);

  it("cerrojos en Postgres: uno a la vez y se liberan", async () => {
    const inner = await withLock("lock:test", 10_000, async () => (await withLock("lock:test", 10_000, async () => 1)).acquired);
    expect(inner).toEqual({ acquired: true, value: false });
    expect((await withLock("lock:test", 10_000, async () => 2)).value).toBe(2);
  });

  it("límite de peticiones y tareas periódicas sin Redis", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rateLimit("k", 3, 60));
    expect(results).toEqual([true, true, true, false]);
    expect(await throttle("t", 60_000)).toBe(true);
    expect(await throttle("t", 60_000)).toBe(false);
    const first = await runScheduledTasks();
    expect(first).toContain("sweep");
    expect(await runScheduledTasks()).not.toContain("sweep");
  });
});
