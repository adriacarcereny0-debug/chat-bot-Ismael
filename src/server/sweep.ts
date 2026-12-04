import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { salesEnabled } from "@/lib/env";
import { throttle } from "@/lib/redis";
import { enqueueConversation, enqueueMedia, enqueueOutbound, enqueueWebhookEvent } from "@/queue/queues";
import { notify } from "./notifications";

/** Barrido de recuperación: reencola lo que quedó a medias (reinicios, cortes, tiempo agotado). */
export async function sweep(): Promise<Record<string, number>> {
  const sql = db();
  const out = { webhooks: 0, conversations: 0, stuckSending: 0, media: 0, outbound: 0 };
  // Eventos persistidos pero nunca procesados
  for (const r of await sql`select id from webhook_events where processed_at is null and received_at < now() - interval '1 minute' and received_at > now() - interval '2 days' order by id limit 200`) {
    await enqueueWebhookEvent(Number(r.id));
    out.webhooks++;
  }
  // Conversaciones con mensajes sin procesar
  for (const r of await sql`select distinct conversation_id from messages where direction = 'in' and processed_at is null and created_at < now() - interval '90 seconds' and created_at > now() - interval '2 days' limit 200`) {
    await enqueueConversation(r.conversation_id, 0, { force: true });
    out.conversations++;
  }
  // Medios pendientes
  for (const r of await sql`select id from messages where direction = 'in' and media->>'status' = 'pending' and created_at < now() - interval '2 minutes' and created_at > now() - interval '1 day' limit 100`) {
    await enqueueMedia(r.id);
    out.media++;
  }
  // Envíos con estado incierto: no se reenvían (evita duplicados), se marcan para revisión
  const stuck = await sql`update messages set status = 'failed', error = 'Estado incierto tras reinicio: revisar antes de reenviar'
    where direction = 'out' and status = 'sending' and status_updated_at < now() - interval '5 minutes' returning org_id, conversation_id`;
  out.stuckSending = stuck.length;
  for (const s of stuck) await notify({ orgId: s.org_id, kind: "send_uncertain", priority: "high", title: "Mensaje con estado incierto", body: "Se interrumpió un envío. Revisa la conversación antes de reenviar.", conversationId: s.conversation_id, link: `/inbox/${s.conversation_id}` });
  // Mensajes en cola huérfanos
  for (const r of await sql`select distinct conversation_id from messages where direction = 'out' and status = 'queued' and created_at < now() - interval '1 minute' limit 200`) {
    await enqueueOutbound(r.conversation_id);
    out.outbound++;
  }
  return out;
}

/**
 * Tareas periódicas sin worker: se lanzan desde el webhook de WhatsApp (tras responder a Meta)
 * y desde Vercel Cron. Cada una se ejecuta como mucho una vez por intervalo entre todas las instancias.
 */
export async function runScheduledTasks(): Promise<string[]> {
  const ran: string[] = [];
  const task = async (name: string, everyMs: number, fn: () => Promise<unknown>) => {
    try {
      if (!(await throttle(name, everyMs))) return;
      await fn();
      ran.push(name);
    } catch (err) {
      logger.error({ err, task: name }, "Tarea periódica fallida");
    }
  };
  await task("sweep", 60_000, sweep);
  await task("cleanup", 3600_000, async () => {
    await db()`delete from rate_counters where expires_at < now()`;
    await db()`delete from app_locks where expires_at < now() - interval '1 hour'`;
  });
  await task("summaries", 15 * 60_000, async () => (await import("./maintenance")).summarizeLongConversations());
  await task("templates", 6 * 3600_000, async () => (await import("./maintenance")).syncTemplates());
  await task("retention", 23 * 3600_000, async () => (await import("./retention")).runRetention());
  if (salesEnabled()) {
    await task("automations", 5 * 60_000, async () => {
      const { scheduleAutomations, executeDueRuns } = await import("@/domain/automations/engine");
      await scheduleAutomations();
      await executeDueRuns();
    });
  }
  return ran;
}
