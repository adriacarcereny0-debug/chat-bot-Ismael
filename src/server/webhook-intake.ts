import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { enqueueWebhookEvent } from "@/queue/queues";
import { eventKey, parseWebhook, type WebhookEvent } from "@/whatsapp/webhook";
import { handleWebhookEvent } from "./inbound";

/**
 * Persiste cada evento con clave única (descarta duplicados de Meta) y lo encola.
 * Si Redis no está disponible el evento queda en BD y el barrido lo recupera.
 */
export async function intakeWhatsAppWebhook(body: unknown): Promise<{ accepted: number; duplicates: number }> {
  const events = parseWebhook(body);
  let accepted = 0;
  let duplicates = 0;
  for (const e of events) {
    if (e.kind === "unknown") continue;
    const rows = await db()`insert into webhook_events(source, event_key, payload) values ('whatsapp', ${eventKey(e)}, ${db().json(e as never)})
      on conflict (source, event_key) do nothing returning id`;
    if (!rows.length) {
      duplicates++;
      continue;
    }
    accepted++;
    try {
      await enqueueWebhookEvent(Number(rows[0].id));
    } catch (err) {
      logger.error({ err }, "No se pudo encolar el evento; lo recuperará el barrido");
    }
  }
  return { accepted, duplicates };
}

function rehydrate(e: WebhookEvent): WebhookEvent {
  if ("message" in e) e.message.timestamp = new Date(e.message.timestamp);
  if (e.kind === "status") e.timestamp = new Date(e.timestamp);
  return e;
}

export async function processWebhookEvent(eventId: number): Promise<void> {
  const sql = db();
  const [row] = await sql`select * from webhook_events where id = ${eventId}`;
  if (!row || row.processed_at) return;
  try {
    await handleWebhookEvent(rehydrate(row.payload as WebhookEvent));
    await sql`update webhook_events set processed_at = now(), error = null where id = ${eventId}`;
  } catch (e) {
    await sql`update webhook_events set error = ${(e as Error).message} where id = ${eventId}`;
    throw e;
  }
}
