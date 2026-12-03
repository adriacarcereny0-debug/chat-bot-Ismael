import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { handleStripeWebhook } from "@/payments/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Webhook de la cuenta de Stripe propia de una empresa (secreto de firma guardado cifrado). */
export async function POST(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(orgId)) return new Response("Not found", { status: 404 });
  const [c] = await db()`select data_enc from integration_credentials where org_id = ${orgId} and provider = 'stripe'`;
  const secret = c ? (JSON.parse(decrypt(c.data_enc)) as { webhookSecret?: string }).webhookSecret : undefined;
  if (!secret) return new Response("Stripe no configurado para esta empresa", { status: 503 });
  return handleStripeWebhook(req, secret, orgId);
}
