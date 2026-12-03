import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { E2E_VERIFY_TOKEN, E2E_WEBHOOK_SECRET } from "./env";

test.describe("API pública", () => {
  test("health informa de base de datos y Redis", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { database: "ok", redis: "ok" } });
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

  test("el webhook de Stripe rechaza firmas no válidas", async ({ request }) => {
    const res = await request.post("/api/webhooks/stripe", { data: "{}", headers: { "stripe-signature": "t=1,v1=00" } });
    expect([400, 503]).toContain(res.status());
  });
});
