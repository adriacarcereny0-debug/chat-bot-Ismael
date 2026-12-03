import Stripe from "stripe";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { formatMoney } from "@/lib/money";
import { markPaymentPaid } from "@/domain/sales/orders";
import { queueAndSend } from "@/server/messaging";
import { notify } from "@/server/notifications";
import { audit } from "@/server/audit";
import { refreshCustomerStage } from "@/server/conversation-processor";


/** Procesa un webhook de Stripe verificado con `secret`. Idempotente por id de evento. */
export async function handleStripeWebhook(req: Request, secret: string, expectedOrgId: string | null): Promise<Response> {
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(raw, req.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }
  const sql = db();
  const fresh = await sql`insert into webhook_events(source, event_key, payload) values ('stripe', ${event.id}, ${sql.json({ type: event.type } as never)})
    on conflict do nothing returning id`;
  if (!fresh.length) return Response.json({ ok: true, duplicate: true });

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      const s = event.data.object as Stripe.Checkout.Session;
      const orgId = s.metadata?.org_id;
      // Con cuentas de Stripe por empresa, el evento sólo puede afectar a la empresa dueña del endpoint
      if (expectedOrgId && orgId !== expectedOrgId) {
        await sql`update webhook_events set processed_at = now() where id = ${fresh[0].id}`;
        return Response.json({ ok: true, ignored: true });
      }
      const paymentId = s.metadata?.payment_id;
      if (orgId && paymentId && s.payment_status === "paid") {
        const [p] = await sql`select amount_cents from payments where id = ${paymentId} and org_id = ${orgId}`;
        // Verificación de importe: debe coincidir con el pedido registrado
        if (!p || p.amount_cents !== s.amount_total) {
          await notify({ orgId, kind: "payment_mismatch", priority: "urgent", title: "Importe de pago no coincide", body: `Sesión ${s.id}: cobrado ${s.amount_total} vs esperado ${p?.amount_cents}` });
        } else {
          const r = await markPaymentPaid(orgId, paymentId, { paymentIntent: typeof s.payment_intent === "string" ? s.payment_intent : null });
          if (r && !r.alreadyPaid) {
            const [o] = await sql`select o.number, o.total_cents, o.conversation_id, o.customer_id, org.currency from orders o join organizations org on org.id = o.org_id where o.id = ${r.orderId}`;
            if (o.conversation_id) {
              await queueAndSend([{ orgId, conversationId: o.conversation_id, sender: "system", body: `¡Pago recibido! ✅ Tu pedido ${o.number} (${formatMoney(o.total_cents, o.currency)}) queda confirmado. Te avisaremos para coordinar la entrega.`, idempotencyKey: `paid:${r.orderId}` }]);
              await refreshCustomerStage(orgId, o.customer_id, o.conversation_id, {});
            }
            await notify({ orgId, kind: "payment", priority: "normal", title: `Pago recibido · ${o.number}`, body: formatMoney(o.total_cents, o.currency), link: `/sales/orders/${r.orderId}` });
            await audit({ orgId, actorType: "webhook", action: "payment.paid", entity: "order", entityId: r.orderId, data: { session: s.id } });
          }
        }
      }
    } else if (event.type === "checkout.session.expired") {
      const s = event.data.object as Stripe.Checkout.Session;
      const org = s.metadata?.org_id;
      if (s.metadata?.payment_id && org && (!expectedOrgId || org === expectedOrgId))
        await sql`update payments set status = 'expired' where id = ${s.metadata.payment_id} and org_id = ${org} and status = 'pending'`;
    } else if (event.type === "checkout.session.async_payment_failed") {
      const s = event.data.object as Stripe.Checkout.Session;
      if (s.metadata?.payment_id && s.metadata.org_id && (!expectedOrgId || s.metadata.org_id === expectedOrgId)) {
        await sql`update payments set status = 'failed' where id = ${s.metadata.payment_id} and org_id = ${s.metadata.org_id}`;
        await notify({ orgId: s.metadata.org_id, kind: "payment_issue", priority: "urgent", title: "Pago fallido", body: `Pedido ${s.metadata.order_id}`, link: `/sales/orders/${s.metadata.order_id}` });
      }
    }
    await sql`update webhook_events set processed_at = now() where id = ${fresh[0].id}`;
    return Response.json({ ok: true });
  } catch (e) {
    logger.error({ err: e }, "Error procesando webhook de Stripe");
    await sql`delete from webhook_events where id = ${fresh[0].id}`; // permitir el reintento de Stripe
    return new Response("Error", { status: 500 });
  }
}
