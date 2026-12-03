import { db } from "@/lib/db";
import { redis } from "@/lib/redis";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, string> = {};
  try {
    await db()`select 1`;
    checks.database = "ok";
  } catch {
    checks.database = "error";
  }
  try {
    await redis().ping();
    checks.redis = "ok";
  } catch {
    checks.redis = "error";
  }
  const ok = Object.values(checks).every((v) => v === "ok");
  return Response.json({ ok, checks }, { status: ok ? 200 : 503 });
}
