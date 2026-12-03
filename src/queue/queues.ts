import { Queue, type JobsOptions } from "bullmq";
import { redisConnectionOptions } from "@/lib/redis";

export const QUEUES = {
  webhook: "webhook",
  media: "media",
  conversation: "conversation",
  outbound: "outbound",
  scheduler: "scheduler",
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

const g = globalThis as unknown as { __queues?: Map<string, Queue> };

export function queue(name: QueueName): Queue {
  g.__queues ??= new Map();
  let q = g.__queues.get(name);
  if (!q) {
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
  await queue(QUEUES.webhook).add("event", { eventId }, { ...retry, jobId: `wh-${eventId}` });
}

/**
 * Agrupa mensajes consecutivos: cada mensaje nuevo reinicia la espera
 * (debounce) y sólo se procesa la conversación cuando el cliente deja de escribir.
 */
export async function enqueueConversation(conversationId: string, delayMs: number, opts: { force?: boolean } = {}) {
  await queue(QUEUES.conversation).add(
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
  await queue(QUEUES.media).add("process", { messageId }, { ...retry, jobId: `media-${messageId}` });
}

export async function enqueueOutbound(conversationId: string, delayMs = 0) {
  await queue(QUEUES.outbound).add("send", { conversationId }, { attempts: 8, backoff: { type: "exponential", delay: 2000 }, delay: delayMs, jobId: `out-${conversationId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` });
}
