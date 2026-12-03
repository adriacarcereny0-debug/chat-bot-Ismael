import { Redis } from "ioredis";
import { env } from "./env";

const g = globalThis as unknown as { __redis?: Redis };

/** Conexión compartida (comandos normales). BullMQ crea las suyas. */
export function redis(): Redis {
  if (!g.__redis) {
    g.__redis = new Redis(env().REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true });
  }
  return g.__redis;
}

export function redisConnectionOptions() {
  const u = new URL(env().REDIS_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

export async function closeRedis() {
  if (g.__redis) {
    await g.__redis.quit();
    g.__redis = undefined;
  }
}

/** Cerrojo distribuido simple (SET NX PX) con liberación segura por token. */
export async function withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<{ acquired: boolean; value?: T }> {
  const r = redis();
  const token = crypto.randomUUID();
  const ok = await r.set(key, token, "PX", ttlMs, "NX");
  if (!ok) return { acquired: false };
  try {
    return { acquired: true, value: await fn() };
  } finally {
    await r.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      key,
      token,
    );
  }
}
