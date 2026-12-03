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

/**
 * Caché de lectura en Redis. Si Redis no responde, se calcula sin caché
 * (nunca bloquea la atención al cliente por un fallo de caché).
 */
export async function cached<T>(key: string, ttlSeconds: number, fn: () => Promise<T>): Promise<T> {
  try {
    const hit = await redis().get(key);
    if (hit !== null) return JSON.parse(hit) as T;
  } catch {
    return fn();
  }
  const value = await fn();
  if (value !== null && value !== undefined) {
    await redis().set(key, JSON.stringify(value), "EX", ttlSeconds).catch(() => {});
  }
  return value;
}

/** Versión de datos de una empresa: al cambiar el catálogo o la base de conocimiento se invalida su caché. */
export async function dataVersion(orgId: string, scope: "catalog" | "kb"): Promise<number> {
  try {
    return Number((await redis().get(`ver:${scope}:${orgId}`)) ?? 0);
  } catch {
    return Date.now(); // sin Redis: versión única => sin aciertos de caché
  }
}

export async function bumpDataVersion(orgId: string, scope: "catalog" | "kb"): Promise<void> {
  await redis().incr(`ver:${scope}:${orgId}`).catch(() => {});
}
