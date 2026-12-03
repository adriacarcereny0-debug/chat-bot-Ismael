/**
 * Worker persistente (Railway / Render / Fly / VPS). Procesa:
 *  - webhook: eventos de Meta ya persistidos
 *  - media: descarga, transcripción y descripción de medios
 *  - conversation: motor IA (un proceso por conversación a la vez)
 *  - outbound: envío ordenado con reintentos y rate limiting
 *  - scheduler: barridos de recuperación, automatizaciones, retención, plantillas
 */
import { Worker, DelayedError, type Job } from "bullmq";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { db, closeDb } from "@/lib/db";
import { redisConnectionOptions, closeRedis } from "@/lib/redis";
import { QUEUES, queue, closeQueues, enqueueConversation, enqueueOutbound, enqueueWebhookEvent, enqueueMedia } from "@/queue/queues";
import { processWebhookEvent } from "@/server/webhook-intake";
import { processConversation } from "@/server/conversation-processor";
import { sendPending } from "@/server/outbound";
import { processMedia } from "@/server/media-processor";
import { RetryLater } from "@/server/errors";
import { notify } from "@/server/notifications";
import { executeDueRuns, scheduleAutomations } from "@/domain/automations/engine";
import { syncTemplates, summarizeLongConversations } from "@/server/maintenance";

/** Reprograma el job sin consumir intentos cuando hay que esperar. */
async function delayable<T>(job: Job, token: string | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof RetryLater) {
      await job.moveToDelayed(Date.now() + e.delayMs, token);
      throw new DelayedError();
    }
    throw e;
  }
}

export async function sweep(): Promise<Record<string, number>> {
  const sql = db();
  const out = { webhooks: 0, conversations: 0, stuckSending: 0, media: 0, outbound: 0 };
  // Eventos persistidos pero nunca procesados (Redis caído, reinicio…)
  for (const r of await sql`select id from webhook_events where processed_at is null and received_at < now() - interval '1 minute' and received_at > now() - interval '2 days' order by id limit 500`) {
    await enqueueWebhookEvent(Number(r.id));
    out.webhooks++;
  }
  // Conversaciones con mensajes sin procesar
  for (const r of await sql`select distinct conversation_id from messages where direction = 'in' and processed_at is null and created_at < now() - interval '90 seconds' and created_at > now() - interval '2 days' limit 500`) {
    await enqueueConversation(r.conversation_id, 0, { force: true });
    out.conversations++;
  }
  // Medios pendientes
  for (const r of await sql`select id from messages where direction = 'in' and media->>'status' = 'pending' and created_at < now() - interval '2 minutes' and created_at > now() - interval '1 day' limit 200`) {
    await enqueueMedia(r.id);
    out.media++;
  }
  // Envíos con estado incierto: no se reenvían (evita duplicados), se marcan para revisión
  const stuck = await sql`update messages set status = 'failed', error = 'Estado incierto tras reinicio: revisar antes de reenviar'
    where direction = 'out' and status = 'sending' and status_updated_at < now() - interval '5 minutes' returning org_id, conversation_id`;
  out.stuckSending = stuck.length;
  for (const s of stuck) await notify({ orgId: s.org_id, kind: "send_uncertain", priority: "high", title: "Mensaje con estado incierto", body: "Se interrumpió un envío. Revisa la conversación antes de reenviar.", conversationId: s.conversation_id, link: `/inbox/${s.conversation_id}` });
  // Mensajes en cola huérfanos
  for (const r of await sql`select distinct conversation_id from messages where direction = 'out' and status = 'queued' and created_at < now() - interval '1 minute' limit 500`) {
    await enqueueOutbound(r.conversation_id);
    out.outbound++;
  }
  return out;
}

export function startWorkers() {
  const e = env();
  const connection = redisConnectionOptions();
  const common = { connection, autorun: true } as const;

  const workers = [
    new Worker(QUEUES.webhook, async (job) => processWebhookEvent(job.data.eventId), { ...common, concurrency: 50 }),
    new Worker(QUEUES.media, async (job, token) => delayable(job, token, () => processMedia(job.data.messageId)), { ...common, concurrency: 10 }),
    new Worker(QUEUES.conversation, async (job, token) => delayable(job, token, () => processConversation(job.data.conversationId)), {
      ...common,
      concurrency: e.WORKER_CONCURRENCY,
      lockDuration: 180_000,
    }),
    new Worker(QUEUES.outbound, async (job, token) => delayable(job, token, () => sendPending(job.data.conversationId)), {
      ...common,
      concurrency: 20,
      limiter: { max: e.WA_SEND_RATE_PER_SECOND, duration: 1000 },
    }),
    new Worker(
      QUEUES.scheduler,
      async (job) => {
        switch (job.name) {
          case "sweep":
            return sweep();
          case "automations":
            await scheduleAutomations();
            return executeDueRuns();
          case "retention": {
            const [r] = await db()`select public.apply_retention() as n`;
            return { expired: r.n };
          }
          case "templates":
            return syncTemplates();
          case "summaries":
            return summarizeLongConversations();
        }
      },
      { ...common, concurrency: 1 },
    ),
  ];

  for (const w of workers) {
    w.on("failed", async (job, err) => {
      logger.error({ queue: w.name, jobId: job?.id, err: err.message, attempts: job?.attemptsMade }, "Job fallido");
      // Conversación agotó reintentos (IA caída): pasar a humano para no dejar al cliente sin respuesta
      if (w.name === QUEUES.conversation && job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        const [c] = await db()`update conversations set mode = 'manual', priority = 'urgent', handoff_reason = 'ai_error', handoff_at = now(), ai_status = 'error'
          where id = ${job.data.conversationId} and mode <> 'manual' returning org_id`;
        if (c) await notify({ orgId: c.org_id, kind: "handoff", priority: "urgent", title: "La IA no está disponible", body: `No se pudo responder tras varios intentos: ${err.message}`, conversationId: job.data.conversationId, link: `/inbox/${job.data.conversationId}` });
      }
    });
    w.on("error", (err) => logger.error({ err, queue: w.name }, "Error del worker"));
  }
  return workers;
}

export async function registerSchedules() {
  const q = queue(QUEUES.scheduler);
  await q.upsertJobScheduler("sweep", { every: 60_000 }, { name: "sweep" });
  await q.upsertJobScheduler("automations", { every: 5 * 60_000 }, { name: "automations" });
  await q.upsertJobScheduler("summaries", { every: 15 * 60_000 }, { name: "summaries" });
  await q.upsertJobScheduler("retention", { pattern: "30 3 * * *" }, { name: "retention" });
  await q.upsertJobScheduler("templates", { pattern: "0 */6 * * *" }, { name: "templates" });
}

async function main() {
  process.env.SERVICE_NAME ??= "mueblebot-worker";
  const workers = startWorkers();
  await registerSchedules();
  logger.info("Worker iniciado");
  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Cerrando worker de forma ordenada…");
    await Promise.allSettled(workers.map((w) => w.close()));
    await closeQueues();
    await closeRedis();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    logger.fatal({ err: e }, "El worker no pudo arrancar");
    process.exit(1);
  });
}
