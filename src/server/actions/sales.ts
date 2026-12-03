"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db, type Tx } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { audit } from "@/server/audit";
import { queueAndSend } from "@/server/messaging";
import { refreshCustomerStage } from "@/server/conversation-processor";
import { isWindowOpen } from "@/whatsapp/window";
import { changeOrderStatus, createOrderFromQuote, markPaymentPaid, ORDER_STATUS_LABEL, canTransition } from "@/domain/sales/orders";
import { itemKey } from "@/domain/sales/pricing";
import { createPaymentLink } from "@/payments/stripe";
import { bool, eurToCents, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();

const CUSTOMER_STATUS_MSG: Record<string, (n: string) => string> = {
  confirmed: (n) => `Tu pedido ${n} está confirmado ✅. Te avisaremos cuando lo preparemos.`,
  preparing: (n) => `Estamos preparando tu pedido ${n}.`,
  shipped: (n) => `Tu pedido ${n} ya está en reparto 🚚.`,
  delivered: (n) => `Tu pedido ${n} figura como entregado. ¡Esperamos que lo disfrutes! Si necesitas algo, escríbenos por aquí.`,
  cancelled: (n) => `Tu pedido ${n} ha sido cancelado. Si tienes cualquier duda, escríbenos.`,
};

async function loadOrder(orgId: string, id: string) {
  const [o] = await db()`select o.*, c.last_inbound_at, cu.opted_out_at from orders o
    left join conversations c on c.id = o.conversation_id join customers cu on cu.id = o.customer_id
    where o.id = ${uuid.parse(id)} and o.org_id = ${orgId}`;
  if (!o) throw new UserError("Pedido no encontrado.");
  return o;
}

/** Avisa al cliente por WhatsApp sólo si la ventana de 24 h está abierta (si no, haría falta plantilla). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tellCustomer(orgId: string, o: Record<string, any>, body: string, key: string, authorId: string): Promise<string> {
  if (!o.conversation_id) return " (sin conversación de WhatsApp asociada)";
  if (!isWindowOpen(o.last_inbound_at)) return " · No se avisó al cliente: la ventana de 24 h está cerrada (usa una plantilla desde la bandeja).";
  await queueAndSend([{ orgId, conversationId: o.conversation_id, sender: "agent", authorId, body, idempotencyKey: key }]);
  return " · Cliente avisado por WhatsApp.";
}

export async function setOrderStatus(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const o = await loadOrder(ctx.orgId, str(fd, "order_id"));
    const to = str(fd, "status");
    if (!canTransition(o.status, to)) throw new UserError(`No se puede pasar de «${ORDER_STATUS_LABEL[o.status]}» a «${ORDER_STATUS_LABEL[to] ?? to}».`);
    if (to === "cancelled" && !(ctx.role === "owner" || ctx.role === "admin" || ctx.role === "manager")) throw new UserError("Sólo un responsable puede cancelar pedidos.");
    await changeOrderStatus(ctx.orgId, o.id, to, { note: optStr(fd, "note") ?? undefined, actorId: ctx.user.id });
    if (to === "delivered") await db()`update orders set delivery_date = coalesce(delivery_date, current_date) where id = ${o.id}`;
    let extra = "";
    if (bool(fd, "notify") && CUSTOMER_STATUS_MSG[to]) {
      extra = await tellCustomer(ctx.orgId, o, CUSTOMER_STATUS_MSG[to](o.number), `status:${o.id}:${to}`, ctx.user.id);
      if (extra.includes("avisado")) await db()`update order_events set notified_customer = true where order_id = ${o.id} and status = ${to}`;
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "order.status", entity: "order", entityId: o.id, data: { from: o.status, to } });
    if (o.conversation_id) await refreshCustomerStage(ctx.orgId, o.customer_id, o.conversation_id, {});
    revalidatePath(`/sales/orders/${o.id}`);
    return `Estado: ${ORDER_STATUS_LABEL[to]}${extra}`;
  });
}

export async function updateOrderDelivery(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const o = await loadOrder(ctx.orgId, str(fd, "order_id"));
    const date = optStr(fd, "delivery_date");
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError("Fecha no válida.");
    await db()`update orders set delivery_date = ${date}, tracking_note = ${optStr(fd, "tracking_note")}, notes = ${optStr(fd, "notes")} where id = ${o.id}`;
    let extra = "";
    if (date && bool(fd, "notify")) {
      const d = new Date(`${date}T12:00:00`).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
      extra = await tellCustomer(ctx.orgId, o, `Te confirmamos la entrega de tu pedido ${o.number} el ${d}.${optStr(fd, "tracking_note") ? ` ${str(fd, "tracking_note")}` : ""}`, `delivery:${o.id}:${date}`, ctx.user.id);
    }
    revalidatePath(`/sales/orders/${o.id}`);
    return `Entrega actualizada${extra}`;
  });
}

export async function sendPaymentLink(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const o = await loadOrder(ctx.orgId, str(fd, "order_id"));
    if (o.payment_status === "paid") throw new UserError("El pedido ya está pagado.");
    if (["cancelled", "returned"].includes(o.status)) throw new UserError("El pedido está cancelado.");
    let link;
    try {
      link = await createPaymentLink(ctx.orgId, o.id);
    } catch (e) {
      throw new UserError(`Stripe rechazó la operación: ${(e as Error).message}`);
    }
    if (!link) throw new UserError("Stripe no está configurado. Añade tu clave en Ajustes → Integraciones.");
    if (o.status === "pending_confirmation") await changeOrderStatus(ctx.orgId, o.id, "pending_payment", { actorId: ctx.user.id, note: "Enlace de pago generado" });
    const [org] = await db()`select currency from organizations where id = ${ctx.orgId}`;
    const extra = bool(fd, "send")
      ? await tellCustomer(ctx.orgId, o, `Aquí tienes el enlace para pagar tu pedido ${o.number} (${formatMoney(o.total_cents, org.currency)}) de forma segura:\n${link.url}`, `paylink:${link.paymentId}`, ctx.user.id)
      : "";
    revalidatePath(`/sales/orders/${o.id}`);
    return { message: `Enlace de pago listo${extra}`, secret: link.url };
  });
}

/** Cobro registrado a mano (transferencia o efectivo): el importe debe coincidir con el pendiente. */
export async function registerManualPayment(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const o = await loadOrder(ctx.orgId, str(fd, "order_id"));
    if (o.payment_status === "paid") throw new UserError("El pedido ya figura como pagado.");
    const method = z.enum(["transfer", "cash", "manual"]).parse(str(fd, "method"));
    const amount = eurToCents(fd, "amount");
    if (amount !== o.total_cents) throw new UserError(`El importe debe ser exactamente ${formatMoney(o.total_cents, "EUR")}. Para pagos parciales anota el detalle en las notas.`);
    const [p] = await db()`insert into payments(org_id, order_id, provider, amount_cents) values (${ctx.orgId}, ${o.id}, ${method}, ${amount}) returning id`;
    await db()`update payments set status = 'expired' where order_id = ${o.id} and provider = 'stripe' and status = 'pending'`;
    await markPaymentPaid(ctx.orgId, p.id);
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "payment.manual", entity: "order", entityId: o.id, data: { method, amount } });
    if (o.conversation_id) await refreshCustomerStage(ctx.orgId, o.customer_id, o.conversation_id, {});
    const extra = bool(fd, "notify") ? await tellCustomer(ctx.orgId, o, `¡Pago recibido! ✅ Tu pedido ${o.number} queda confirmado.`, `paid:${o.id}`, ctx.user.id) : "";
    revalidatePath(`/sales/orders/${o.id}`);
    return `Pago registrado y factura emitida${extra}`;
  });
}

export async function createReturn(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const o = await loadOrder(ctx.orgId, str(fd, "order_id"));
    const reason = z.string().min(3, "Indica el motivo").max(1000).parse(str(fd, "reason"));
    await db()`insert into returns(org_id, order_id, reason) values (${ctx.orgId}, ${o.id}, ${reason})`;
    revalidatePath(`/sales/orders/${o.id}`);
    return "Devolución registrada";
  });
}

export async function updateReturn(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const status = z.enum(["approved", "rejected", "received", "refunded"]).parse(str(fd, "status"));
    const refund = eurToCents(fd, "refund");
    const [r] = await db()`select r.*, o.total_cents, o.status as order_status from returns r join orders o on o.id = r.order_id where r.id = ${uuid.parse(str(fd, "return_id"))} and r.org_id = ${ctx.orgId}`;
    if (!r) throw new UserError("Devolución no encontrada.");
    if (refund !== null && (refund < 0 || refund > r.total_cents)) throw new UserError("El reembolso no puede superar el total del pedido.");
    await db()`update returns set status = ${status}, refund_cents = coalesce(${refund}, refund_cents) where id = ${r.id}`;
    if (status === "refunded") {
      await db()`update orders set payment_status = ${refund !== null && refund < r.total_cents ? "partially_refunded" : "refunded"} where id = ${r.order_id}`;
      if (canTransition(r.order_status, "returned") && (refund === null || refund >= r.total_cents)) await changeOrderStatus(ctx.orgId, r.order_id, "returned", { actorId: ctx.user.id, note: "Devolución reembolsada" });
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "return.updated", entity: "order", entityId: r.order_id, data: { status, refund } });
    revalidatePath(`/sales/orders/${r.order_id}`);
    return "Devolución actualizada. Recuerda emitir el reembolso en tu pasarela o banco si procede.";
  });
}

export async function quoteOp(_: ActionState, fd: FormData): Promise<ActionState> {
  let goTo: string | null = null;
  const res = await runAction("agent", async (ctx) => {
    const sql = db();
    const [q] = await sql`select q.*, c.last_inbound_at from quotes q left join conversations c on c.id = q.conversation_id where q.id = ${uuid.parse(str(fd, "quote_id"))} and q.org_id = ${ctx.orgId}`;
    if (!q) throw new UserError("Presupuesto no encontrado.");
    const op = str(fd, "op");
    if (op === "cancel") {
      await sql`update quotes set status = 'cancelled' where id = ${q.id}`;
      revalidatePath(`/sales/quotes/${q.id}`);
      return "Presupuesto anulado";
    }
    if (op === "approve") {
      if (q.status !== "pending_approval") throw new UserError("El presupuesto no está pendiente de aprobación.");
      await sql`update quotes set status = 'sent' where id = ${q.id}`;
      const [org] = await sql`select currency from organizations where id = ${ctx.orgId}`;
      const extra = await tellCustomer(ctx.orgId, q, `Te confirmo el presupuesto ${q.number}: ${formatMoney(q.total_cents, org.currency)}. Válido hasta el ${new Date(q.valid_until).toLocaleDateString("es-ES")}. ¿Quieres que lo tramitemos?`, `quote-ok:${q.id}`, ctx.user.id);
      revalidatePath(`/sales/quotes/${q.id}`);
      return `Presupuesto aprobado${extra}`;
    }
    if (op === "order") {
      if (["cancelled", "expired"].includes(q.status)) throw new UserError("El presupuesto está anulado o caducado.");
      const r = await createOrderFromQuote(ctx.orgId, q.id, {
        address: {
          recipientName: z.string().min(2, "Falta el nombre").parse(str(fd, "recipient")),
          line1: z.string().min(4, "Falta la dirección").parse(str(fd, "line1")),
          city: z.string().min(2, "Falta la ciudad").parse(str(fd, "city")),
          postalCode: z.string().min(4, "Falta el código postal").parse(str(fd, "postal_code")),
          province: optStr(fd, "province"),
          floor: optStr(fd, "floor"),
          hasElevator: str(fd, "elevator") === "" ? null : str(fd, "elevator") === "yes",
          notes: optStr(fd, "notes"),
        },
        slotId: null,
        requireConfirmation: true,
        byAi: false,
      });
      if (!r.ok) throw new UserError(r.error);
      await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "order.created", entity: "order", entityId: r.orderId, data: { quote: q.number } });
      goTo = `/sales/orders/${r.orderId}`;
      return "Pedido creado";
    }
    throw new UserError("Operación no válida.");
  });
  if (res.ok && goTo) redirect(goTo);
  return res;
}

/** Decisión humana sobre una petición de descuento que superaba lo autorizado a la IA. */
export async function decideDiscount(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const [r] = await sql`select d.*, c.last_inbound_at, c.sales_state, p.name as product_name from discount_requests d
      join conversations c on c.id = d.conversation_id left join products p on p.id = d.product_id
      where d.id = ${uuid.parse(str(fd, "request_id"))} and d.org_id = ${ctx.orgId} and d.status = 'pending'`;
    if (!r) throw new UserError("La petición ya fue resuelta.");
    const [org] = await sql`select currency from organizations where id = ${ctx.orgId}`;
    if (str(fd, "decision") === "reject") {
      await sql`update discount_requests set status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now() where id = ${r.id}`;
      const msg = optStr(fd, "message");
      const extra = msg ? await tellCustomer(ctx.orgId, { conversation_id: r.conversation_id, last_inbound_at: r.last_inbound_at }, msg, `disc-no:${r.id}`, ctx.user.id) : "";
      revalidatePath("/sales/discounts");
      return `Petición rechazada${extra}`;
    }
    const total = eurToCents(fd, "approved_total");
    if (!total || total <= 0) throw new UserError("Indica el precio total autorizado.");
    if (total > r.list_price_cents) throw new UserError("El precio autorizado no puede superar el precio de lista.");
    const unit = Math.round(total / r.quantity);
    await sql.begin(async (tx: Tx) => {
      await tx`update discount_requests set status = 'approved', approved_price_cents = ${total}, decided_by = ${ctx.user.id}, decided_at = now() where id = ${r.id}`;
      if (r.product_id) {
        const state = { ...(r.sales_state ?? {}) };
        state.offer = {
          items: [{ key: itemKey(r.product_id), quantity: r.quantity }],
          unitPrices: { [itemKey(r.product_id)]: unit },
          totalCents: unit * r.quantity,
          expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
          concessions: 99,
          approvedBy: ctx.user.id,
        };
        await tx`update conversations set sales_state = ${tx.json(state as never)} where id = ${r.conversation_id}`;
      }
    });
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "discount.approved", entity: "conversation", entityId: r.conversation_id, data: { list: r.list_price_cents, approved: total } });
    const extra = bool(fd, "notify")
      ? await tellCustomer(ctx.orgId, { conversation_id: r.conversation_id, last_inbound_at: r.last_inbound_at }, `Buenas noticias: lo he consultado y te lo podemos dejar en ${formatMoney(unit * r.quantity, org.currency)}${r.product_name ? ` (${r.quantity > 1 ? `${r.quantity}× ` : ""}${r.product_name})` : ""}. La oferta es válida 72 horas. ¿Lo preparamos?`, `disc-ok:${r.id}`, ctx.user.id)
      : "";
    revalidatePath("/sales/discounts");
    return `Precio autorizado: ${formatMoney(unit * r.quantity, org.currency)}. El presupuesto y el pedido lo respetarán durante 72 h${extra}`;
  });
}
