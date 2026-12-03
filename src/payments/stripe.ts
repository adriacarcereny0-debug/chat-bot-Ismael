import Stripe from "stripe";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { env, isLiveStripeKey } from "@/lib/env";

/** Cliente Stripe: clave propia de la empresa (cifrada) o clave de la plataforma. */
export async function stripeFor(orgId: string): Promise<Stripe | null> {
  const [cred] = await db()`select data_enc from integration_credentials where org_id = ${orgId} and provider = 'stripe'`;
  const key = cred ? (JSON.parse(decrypt(cred.data_enc)) as { secretKey: string }).secretKey : env().STRIPE_SECRET_KEY;
  if (!key) return null;
  // Staging y local nunca cobran de verdad aunque una empresa haya guardado su clave real
  if (env().APP_ENV !== "production" && isLiveStripeKey(key)) throw new Error("Clave real de Stripe bloqueada fuera de producción");
  return new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000 });
}

/**
 * Crea un enlace de pago seguro (Stripe Checkout) por el importe EXACTO del
 * pedido almacenado en base de datos. La IA nunca fija el importe.
 */
export async function createPaymentLink(orgId: string, orderId: string): Promise<{ url: string; paymentId: string } | null> {
  const sql = db();
  const [order] = await sql`select o.*, c.email from orders o join customers c on c.id = o.customer_id where o.id = ${orderId} and o.org_id = ${orgId}`;
  if (!order) throw new Error("Pedido no encontrado");
  if (order.payment_status === "paid") throw new Error("El pedido ya está pagado");
  const existing = await sql`select id, url from payments where order_id = ${orderId} and provider = 'stripe' and status = 'pending' and created_at > now() - interval '23 hours'`;
  if (existing.length && existing[0].url) return { url: existing[0].url, paymentId: existing[0].id };

  const stripe = await stripeFor(orgId);
  if (!stripe) return null;
  const [org] = await sql`select name, currency from organizations where id = ${orgId}`;
  const [payment] = await sql`insert into payments(org_id, order_id, provider, amount_cents, currency) values (${orgId}, ${orderId}, 'stripe', ${order.total_cents}, ${org.currency}) returning id`;
  const session = await stripe.checkout.sessions.create(
    {
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: String(org.currency).toLowerCase(),
            unit_amount: order.total_cents,
            product_data: { name: `Pedido ${order.number} · ${org.name}` },
          },
        },
      ],
      customer_email: order.email ?? undefined,
      expires_at: Math.floor(Date.now() / 1000) + 23 * 3600,
      success_url: `${env().APP_URL}/pago/ok?o=${order.number}`,
      cancel_url: `${env().APP_URL}/pago/cancelado?o=${order.number}`,
      metadata: { org_id: orgId, order_id: orderId, payment_id: payment.id },
      payment_intent_data: { metadata: { org_id: orgId, order_id: orderId, payment_id: payment.id } },
    },
    { idempotencyKey: `pay-${payment.id}` },
  );
  await sql`update payments set stripe_session_id = ${session.id}, url = ${session.url} where id = ${payment.id}`;
  await sql`update orders set payment_status = 'pending' where id = ${orderId}`;
  return { url: session.url!, paymentId: payment.id };
}
