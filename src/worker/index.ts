/**
 * Worker persistente OPCIONAL (sólo si hay REDIS_URL; en Vercel sin Redis no hace falta). Procesa:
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
import { QUEUES, queue, closeQueues } from "@/queue/queues";
import { sweep } from "@/server/sweep";
export { sweep };
import { processWebhookEvent } from "@/server/webhook-intake";
import { processConversation, giveUpConversation } from "@/server/conversation-processor";
import { sendPending } from "@/server/outbound";
import { processMedia } from "@/server/media-processor";
import { RetryLater } from "@/server/errors";
import { executeDueRuns, scheduleAutomations } from "@/domain/automations/engine";
import { syncTemplates, summarizeLongConversations } from "@/server/maintenance";
import { runRetention } from "@/server/retention";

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
          case "retention":
            return runRetention();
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
        await giveUpConversation(job.data.conversationId, err.message);
      }
    });
    w.on("error", (err) => logger.error({ err, queue: w.name }, "Error del worker"));
  }
  return workers;
}

export async function registerSchedules() {
  const q = await queue(QUEUES.scheduler);
  await q.upsertJobScheduler("sweep", { every: 60_000 }, { name: "sweep" });
  await q.upsertJobScheduler("automations", { every: 5 * 60_000 }, { name: "automations" });
  await q.upsertJobScheduler("summaries", { every: 15 * 60_000 }, { name: "summaries" });
  await q.upsertJobScheduler("retention", { pattern: "30 3 * * *" }, { name: "retention" });
  await q.upsertJobScheduler("templates", { pattern: "0 */6 * * *" }, { name: "templates" });
}

async function main() {
  if (!env().REDIS_URL) throw new Error("El worker necesita REDIS_URL. Sin Redis no hace falta worker: todo se procesa en Vercel.");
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
