import { AsyncLocalStorage } from "node:async_hooks";
import type { JobsOptions, Queue } from "bullmq";
import { after } from "next/server";
import { redisEnabled } from "@/lib/env";
import { logger } from "@/lib/logger";
import { db } from "@/lib/db";
import { redisConnectionOptions } from "@/lib/redis";
import { RetryLater } from "@/server/errors";

/**
 * Dos modos de ejecución:
 *  - Con REDIS_URL: colas BullMQ procesadas por el worker persistente (src/worker).
 *  - Sin REDIS_URL (lo normal en Vercel): los trabajos se ejecutan en la propia
 *    función, después de responder (after()), en orden y con reintentos. Todo el
 *    estado vive en Postgres, así que si una ejecución se corta el barrido
 *    periódico (src/server/sweep.ts) lo recupera.
 */
export const QUEUES = {
  webhook: "webhook",
  media: "media",
  conversation: "conversation",
  outbound: "outbound",
  scheduler: "scheduler",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

const g = globalThis as unknown as { __queues?: Map<string, Queue>; __bullmq?: typeof import("bullmq") };

async function bull(): Promise<typeof import("bullmq")> {
  g.__bullmq ??= await import("bullmq");
  return g.__bullmq;
}

export async function queue(name: QueueName): Promise<Queue> {
  g.__queues ??= new Map();
  let q = g.__queues.get(name);
  if (!q) {
    const { Queue } = await bull();
    q = new Queue(name, {
      connection: redisConnectionOptions(),
      defaultJobOptions: { removeOnComplete: { count: 2000, age: 24 * 3600 }, removeOnFail: { count: 5000, age: 7 * 24 * 3600 } },
    });
    g.__queues.set(name, q);
  }
  return q;
}

export async function closeQueues() {
  for (const q of g.__queues?.values() ?? []) await q.close();
  g.__queues?.clear();
}

const retry: JobsOptions = { attempts: 5, backoff: { type: "exponential", delay: 3000 } };

export async function enqueueWebhookEvent(eventId: number) {
  if (!redisEnabled()) return dispatch({ kind: "webhook", id: String(eventId), delayMs: 0 });
  await (await queue(QUEUES.webhook)).add("event", { eventId }, { ...retry, jobId: `wh-${eventId}` });
}

/**
 * Agrupa mensajes consecutivos: cada mensaje nuevo reinicia la espera
 * (debounce) y sólo se procesa la conversación cuando el cliente deja de escribir.
 */
export async function enqueueConversation(conversationId: string, delayMs: number, opts: { force?: boolean } = {}) {
  if (!redisEnabled()) {
    const snapshot = opts.force ? undefined : await latestInbound(conversationId);
    return dispatch({ kind: "conversation", id: conversationId, delayMs, snapshot });
  }
  await (await queue(QUEUES.conversation)).add(
    "process",
    { conversationId },
    {
      attempts: 4,
      backoff: { type: "exponential", delay: 5000 },
      delay: delayMs,
      ...(opts.force
        ? { jobId: `conv-${conversationId}-${Date.now()}` }
        : { deduplication: { id: `conv-${conversationId}`, ttl: delayMs, extend: true, replace: true } }),
    },
  );
}

export async function enqueueMedia(messageId: string) {
  if (!redisEnabled()) return dispatch({ kind: "media", id: messageId, delayMs: 0 });
  await (await queue(QUEUES.media)).add("process", { messageId }, { ...retry, jobId: `media-${messageId}` });
}

export async function enqueueOutbound(conversationId: string, delayMs = 0) {
  if (!redisEnabled()) return dispatch({ kind: "outbound", id: conversationId, delayMs });
  await (await queue(QUEUES.outbound)).add("send", { conversationId }, { attempts: 8, backoff: { type: "exponential", delay: 2000 }, delay: delayMs, jobId: `out-${conversationId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` });
}

/* ───────────────────────── Ejecución en proceso (sin Redis) ───────────────────────── */

type Kind = "webhook" | "media" | "conversation" | "outbound";
interface InlineJob {
  kind: Kind;
  id: string;
  delayMs: number;
  /** Último mensaje entrante al encolar: si llega otro durante la espera, esta ejecución se omite (debounce). */
  snapshot?: string | null;
}

const POLICY: Record<Kind, { attempts: number; backoffMs: number }> = {
  webhook: { attempts: 5, backoffMs: 1000 },
  media: { attempts: 4, backoffMs: 2000 },
  conversation: { attempts: 4, backoffMs: 3000 },
  outbound: { attempts: 6, backoffMs: 1500 },
};
/** Tiempo máximo que un trabajo puede esperar o reintentar dentro de una función (el resto lo recoge el barrido). */
const JOB_DEADLINE_MS = 150_000;

const als = new AsyncLocalStorage<{ jobs: InlineJob[] }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function latestInbound(conversationId: string): Promise<string | null> {
  const [r] = await db()`select id from messages where conversation_id = ${conversationId} and direction = 'in' order by created_at desc, id desc limit 1`;
  return r?.id ?? null;
}

/**
 * Si ya estamos dentro de una ejecución, el trabajo se añade a su lista y se hace
 * al terminar el actual (así un trabajo nunca espera a un cerrojo que tiene él mismo).
 * Si no, se programa para después de la respuesta.
 */
function dispatch(job: InlineJob): void {
  const store = als.getStore();
  if (store) {
    store.jobs.push(job);
    return;
  }
  const run = () => als.run({ jobs: [job] }, drain);
  scheduleAfterResponse(run);
}

/** after() de Next si hay petición en curso; si no (scripts, pruebas), en segundo plano. */
export function scheduleAfterResponse(fn: () => Promise<unknown>): void {
  const safe = () =>
    fn().catch((err) => {
      logger.error({ err }, "Error en tarea en segundo plano");
    });
  try {
    after(safe); // fuera de una petición (worker, scripts, pruebas) lanza error

  } catch {
    void safe();
  }
}

async function drain(): Promise<void> {
  const store = als.getStore()!;
  while (store.jobs.length) {
    const job = store.jobs.shift()!;
    await runInline(job);
  }
}

/** Ejecuta trabajos pendientes en esta misma llamada (pruebas y tareas programadas). */
export async function runInlineNow(fn: () => Promise<unknown>): Promise<void> {
  await als.run({ jobs: [] }, async () => {
    await fn();
    await drain();
  });
}

async function runInline(job: InlineJob): Promise<void> {
  const started = Date.now();
  if (job.delayMs > 0) await sleep(job.delayMs);
  if (job.kind === "conversation" && job.snapshot !== undefined) {
    // Debounce: llegó otro mensaje durante la espera => lo procesará su propia ejecución
    if ((await latestInbound(job.id)) !== job.snapshot) return;
  }
  const { attempts, backoffMs } = POLICY[job.kind];
  let failures = 0;
  for (;;) {
    try {
      await execute(job);
      return;
    } catch (e) {
      const elapsed = Date.now() - started;
      if (e instanceof RetryLater) {
        if (elapsed + e.delayMs > JOB_DEADLINE_MS) {
          logger.warn({ job, reason: e.message }, "Trabajo aplazado: lo recuperará el barrido");
          return;
        }
        await sleep(e.delayMs);
        continue;
      }
      failures++;
      const err = e as Error;
      logger.error({ job, err: err.message, attempt: failures }, "Trabajo fallido");
      const wait = Math.min(backoffMs * 2 ** (failures - 1), 30_000);
      if (failures >= attempts || elapsed + wait > JOB_DEADLINE_MS) {
        if (job.kind === "conversation" && failures >= attempts) {
          const { giveUpConversation } = await import("@/server/conversation-processor");
          await giveUpConversation(job.id, err.message).catch(() => {});
        }
        return;
      }
      await sleep(wait);
    }
  }
}

async function execute(job: InlineJob): Promise<void> {
  switch (job.kind) {
    case "webhook":
      return (await import("@/server/webhook-intake")).processWebhookEvent(Number(job.id));
    case "media":
      await (await import("@/server/media-processor")).processMedia(job.id);
      return;
    case "conversation":
      await (await import("@/server/conversation-processor")).processConversation(job.id);
      return;
    case "outbound":
      await (await import("@/server/outbound")).sendPending(job.id);
      return;
  }
}
