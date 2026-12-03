import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { E2E_WEBHOOK_SECRET } from "./env";
import { openConversation } from "./helpers";

/**
 * Flujo completo: Meta entrega un mensaje firmado → se persiste → el worker lo
 * procesa → aparece en la bandeja. Sin clave de IA configurada, la conversación
 * debe pasar a un humano en lugar de quedarse sin respuesta.
 */
test("un mensaje entrante llega a la bandeja y, sin IA disponible, se deriva a un humano", async ({ page, request }) => {
  const from = `3462${Date.now().toString().slice(-7)}`;
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "DEMO_WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "34600000000", phone_number_id: "DEMO_PHONE_ID" },
              contacts: [{ profile: { name: "Cliente E2E" }, wa_id: from }],
              messages: [{ from, id: `wamid.E2E${from}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Hola, ¿tenéis el sofá Nórdico en beige?" } }],
            },
          },
        ],
      },
    ],
  };
  const raw = JSON.stringify(payload);
  const sig = createHmac("sha256", E2E_WEBHOOK_SECRET).update(raw).digest("hex");
  const res = await request.post("/api/webhooks/whatsapp", { data: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` } });
  expect(res.status()).toBe(200);
  // Reentrega idéntica de Meta: no debe duplicar el mensaje
  expect((await request.post("/api/webhooks/whatsapp", { data: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` } })).status()).toBe(200);

  await expect(async () => {
    await page.goto("/inbox");
    await expect(page.getByText("Cliente E2E").first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await openConversation(page, "Cliente E2E");
  await expect(page.locator("section").getByText("Hola, ¿tenéis el sofá Nórdico en beige?")).toHaveCount(1);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("Requiere atención:")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
});
