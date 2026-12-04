import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { E2E_VERIFY_TOKEN, E2E_WEBHOOK_SECRET } from "./env";

test.describe("API pública", () => {
  test("health informa de la base de datos y del modo de cola", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { database: "ok", queue: "vercel" } });
  });

  test("verificación del webhook de Meta sólo con el token correcto", async ({ request }) => {
    const ok = await request.get(`/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${E2E_VERIFY_TOKEN}&hub.challenge=12345`);
    expect(ok.status()).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await request.get("/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=12345");
    expect(bad.status()).toBe(403);
  });

  test("rechaza eventos de WhatsApp sin firma válida", async ({ request }) => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const none = await request.post("/api/webhooks/whatsapp", { data: body, headers: { "content-type": "application/json" } });
    expect(none.status()).toBe(401);
    const forged = createHmac("sha256", "otro-secreto").update(body).digest("hex");
    const bad = await request.post("/api/webhooks/whatsapp", { data: body, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${forged}` } });
    expect(bad.status()).toBe(401);
    const good = createHmac("sha256", E2E_WEBHOOK_SECRET).update(body).digest("hex");
    const ok = await request.post("/api/webhooks/whatsapp", { data: body, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${good}` } });
    expect(ok.status()).toBe(200);
  });

  test("la API de catálogo exige clave", async ({ request }) => {
    expect((await request.get("/api/v1/products")).status()).toBe(401);
    expect((await request.get("/api/v1/products", { headers: { authorization: "Bearer mb_falsa" } })).status()).toBe(401);
  });

  test("sin módulo de ventas no existen los pagos ni el webhook de Stripe", async ({ request }) => {
    const res = await request.post("/api/webhooks/stripe", { data: "{}", headers: { "stripe-signature": "t=1,v1=00" } });
    expect(res.status()).toBe(404);
  });

  test("el cron exige el secreto de Vercel", async ({ request }) => {
    expect((await request.get("/api/cron")).status()).toBe(401);
    expect((await request.get("/api/cron", { headers: { authorization: "Bearer falso" } })).status()).toBe(401);
    const ok = await request.get("/api/cron", { headers: { authorization: "Bearer e2e-cron-secret" } });
    expect(ok.status()).toBe(200);
    expect((await ok.json()).ok).toBe(true);
  });
});
