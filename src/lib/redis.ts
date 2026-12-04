import { Redis } from "ioredis";
import { env, redisEnabled } from "./env";
import { db } from "./db";

const g = globalThis as unknown as { __redis?: Redis };

/** Conexión compartida (comandos normales). Sólo existe si hay REDIS_URL. BullMQ crea las suyas. */
export function redis(): Redis {
  const url = env().REDIS_URL;
  if (!url) throw new Error("Redis no está configurado (REDIS_URL)");
  if (!g.__redis) {
    g.__redis = new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true });
  }
  return g.__redis;
}

export function redisConnectionOptions() {
  const url = env().REDIS_URL;
  if (!url) throw new Error("Redis no está configurado (REDIS_URL)");
  const u = new URL(url);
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

/**
 * Cerrojo distribuido con liberación segura por token.
 * Con Redis: SET NX PX. Sin Redis: fila en public.app_locks (caduca sola si el proceso muere).
 */
export async function withLock<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<{ acquired: boolean; value?: T }> {
  const token = crypto.randomUUID();
  if (!redisEnabled()) {
    if (!(await acquirePgLock(key, token, ttlMs))) return { acquired: false };
    try {
      return { acquired: true, value: await fn() };
    } finally {
      await db()`delete from app_locks where key = ${key} and token = ${token}`.catch(() => {});
    }
  }
  const r = redis();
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

async function acquirePgLock(key: string, token: string, ttlMs: number): Promise<boolean> {
  const rows = await db()`insert into app_locks(key, token, expires_at) values (${key}, ${token}, now() + ${ttlMs} * interval '1 millisecond')
    on conflict (key) do update set token = excluded.token, expires_at = excluded.expires_at
    where app_locks.expires_at < now()
    returning token`;
  return rows.length > 0;
}

/**
 * Ejecuta como mucho una vez por intervalo (entre todas las instancias).
 * La marca no se libera: caduca sola al terminar el intervalo.
 */
export async function throttle(key: string, everyMs: number): Promise<boolean> {
  if (!redisEnabled()) return acquirePgLock(`throttle:${key}`, crypto.randomUUID(), everyMs);
  return (await redis().set(`throttle:${key}`, "1", "PX", everyMs, "NX")) === "OK";
}

/**
 * Caché de lectura en Redis. Sin Redis, o si no responde, se calcula sin caché
 * (nunca bloquea la atención al cliente por un fallo de caché).
 */
export async function cached<T>(key: string, ttlSeconds: number, fn: () => Promise<T>): Promise<T> {
  if (!redisEnabled()) return fn();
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
  if (!redisEnabled()) return 0; // sin Redis no hay caché que invalidar
  try {
    return Number((await redis().get(`ver:${scope}:${orgId}`)) ?? 0);
  } catch {
    return Date.now(); // Redis caído: versión única => sin aciertos de caché
  }
}

export async function bumpDataVersion(orgId: string, scope: "catalog" | "kb"): Promise<void> {
  if (!redisEnabled()) return;
  await redis().incr(`ver:${scope}:${orgId}`).catch(() => {});
}
