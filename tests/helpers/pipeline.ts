import { db } from "@/lib/db";
import { intakeWhatsAppWebhook, processWebhookEvent } from "@/server/webhook-intake";
import { processConversation } from "@/server/conversation-processor";
import { sendPending } from "@/server/outbound";
import { inboundPayload } from "./whatsapp";

/** Recibe mensajes como lo haría el webhook y procesa los eventos pendientes. */
export async function receive(from: string, texts: string | string[], opts: Parameters<typeof inboundPayload>[2] = {}) {
  const ids: string[] = [];
  for (const t of Array.isArray(texts) ? texts : [texts]) {
    const p = inboundPayload(from, t, opts);
    ids.push(p.id);
    await intakeWhatsAppWebhook(p.body);
  }
  await drainWebhooks();
  return ids;
}

export async function drainWebhooks() {
  const rows = await db()`select id from webhook_events where processed_at is null order by id`;
  for (const r of rows) await processWebhookEvent(Number(r.id));
}

export async function conversationFor(waId: string) {
  const [c] = await db()`select c.* from conversations c join customers cu on cu.id = c.customer_id where cu.wa_id = ${waId} order by c.created_at desc limit 1`;
  return c;
}

/** Ejecuta el procesador (como haría el worker) y envía lo pendiente. */
export async function respond(waId: string) {
  const conv = await conversationFor(waId);
  const r = await processConversation(conv.id);
  const s = await sendPending(conv.id);
  return { ...r, ...s, conversationId: conv.id as string };
}

export async function outMessages(conversationId: string) {
  return db()`select * from messages where conversation_id = ${conversationId} and direction = 'out' order by created_at, id`;
}
