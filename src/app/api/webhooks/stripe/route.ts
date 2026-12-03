import { env } from "@/lib/env";
import { handleStripeWebhook } from "@/payments/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Webhook de la cuenta de Stripe de la plataforma (STRIPE_WEBHOOK_SECRET). */
export async function POST(req: Request) {
  const secret = env().STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Stripe no configurado", { status: 503 });
  return handleStripeWebhook(req, secret, null);
}
