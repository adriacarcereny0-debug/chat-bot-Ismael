import { redis } from "@/lib/redis";

/** Ventana fija en Redis. Devuelve false si se supera el límite. Falla abierta si Redis no responde. */
export async function rateLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
  try {
    const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSeconds)}`;
    const n = await redis().incr(k);
    if (n === 1) await redis().expire(k, windowSeconds);
    return n <= max;
  } catch {
    return true;
  }
}
