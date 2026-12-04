import { env, redisEnabled } from "@/lib/env";
import { logger } from "@/lib/logger";
import { safeEqual } from "@/lib/crypto";
import { verifyMetaSignature } from "@/whatsapp/webhook";
import { intakeWhatsAppWebhook } from "@/server/webhook-intake";
import { scheduleAfterResponse } from "@/queue/queues";
import { runScheduledTasks } from "@/server/sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Sin Redis, la respuesta de la IA se genera aquí mismo tras contestar a Meta (after()). */
export const maxDuration = 300;

/** Verificación del webhook (hub.challenge) al configurarlo en Meta. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const expected = env().META_WEBHOOK_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && safeEqual(token, expected)) return new Response(challenge, { status: 200 });
  return new Response("Forbidden", { status: 403 });
}

/** Recepción de eventos: firma verificada, persistencia idempotente y respuesta inmediata. */
export async function POST(req: Request) {
  const secret = env().META_APP_SECRET;
  if (!secret) return new Response("Webhook no configurado", { status: 503 });
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), secret)) {
    logger.warn("Firma de webhook de Meta no válida");
    return new Response("Invalid signature", { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  try {
    const r = await intakeWhatsAppWebhook(body);
    if (!redisEnabled()) scheduleAfterResponse(runScheduledTasks); // barrido y tareas periódicas, sin worker
    return Response.json({ ok: true, ...r });
  } catch (e) {
    // 500 => Meta reintenta la entrega (los duplicados se descartan por clave única)
    logger.error({ err: e }, "Error persistiendo webhook");
    return new Response("Temporary error", { status: 500 });
  }
}
