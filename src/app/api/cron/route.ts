import { env, redisEnabled } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { runInlineNow } from "@/queue/queues";
import { runScheduledTasks } from "@/server/sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Vercel Cron (vercel.json). Garantiza que el barrido y las tareas diarias se ejecutan
 * aunque no entren mensajes. Vercel firma la llamada con "Authorization: Bearer CRON_SECRET".
 */
export async function GET(req: Request) {
  const secret = env().CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  if (redisEnabled()) return Response.json({ ok: true, skipped: "Con Redis las tareas las ejecuta el worker" });
  let ran: string[] = [];
  await runInlineNow(async () => {
    ran = await runScheduledTasks();
  });
  logger.info({ ran }, "Cron ejecutado");
  return Response.json({ ok: true, ran });
}
