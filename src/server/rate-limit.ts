import { redisEnabled } from "@/lib/env";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";

/**
 * Ventana fija. Devuelve false si se supera el límite.
 * Con Redis usa INCR; sin él, un contador en Postgres. Falla abierta si el almacén no responde.
 */
export async function rateLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
  try {
    const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSeconds)}`;
    if (!redisEnabled()) {
      const [r] = await db()`insert into rate_counters(key, n, expires_at) values (${k}, 1, now() + ${windowSeconds} * interval '1 second')
        on conflict (key) do update set n = rate_counters.n + 1 returning n`;
      return Number(r.n) <= max;
    }
    const n = await redis().incr(k);
    if (n === 1) await redis().expire(k, windowSeconds);
    return n <= max;
  } catch {
    return true;
  }
}
