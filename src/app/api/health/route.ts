import { db } from "@/lib/db";
import { redis } from "@/lib/redis";
import { redisEnabled } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Falla en 3 s en vez de quedarse esperando a un servicio caído (Redis reintenta sin límite). */
function withTimeout<T>(p: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

export async function GET() {
  const checks: Record<string, string> = {};
  try {
    await withTimeout(db()`select 1`);
    checks.database = "ok";
  } catch {
    checks.database = "error";
  }
  if (redisEnabled()) {
    try {
      await withTimeout(redis().ping());
      checks.redis = "ok";
    } catch {
      checks.redis = "error";
    }
  }
  const ok = Object.values(checks).every((v) => v === "ok");
  checks.queue = redisEnabled() ? "redis" : "vercel";
  return Response.json({ ok, checks }, { status: ok ? 200 : 503 });
}
