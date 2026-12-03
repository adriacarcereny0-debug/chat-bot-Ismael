import { db, type DbLike, type Tx } from "@/lib/db";
import { quoteShipping, type ShippingQuote } from "@/domain/logistics/shipping";
import { bookSlot, loadZones } from "@/domain/logistics/service";
import { finalUnitPrices, loadNegotiationSettings, priceLines, type CartItemInput, type PricedLine, type StoredOffer } from "./pricing";

export interface DeliveryInput {
  postalCode?: string | null;
  deliveryType: "street" | "upstairs" | "pickup";
  floor?: number | null;
  hasElevator?: boolean | null;
  assembly?: boolean;
}

export interface QuoteBreakdown {
  lines: { key: string; productId: string; variantId: string | null; name: string; reference: string; quantity: number; listUnitCents: number; unitCents: number; discountCents: number; totalCents: number; available: boolean }[];
  subtotalCents: number; // a PVP vigente
  discountCents: number;
  shipping: Extract<ShippingQuote, { ok: true }>;
  shippingCents: number;
  assemblyCents: number;
  totalCents: number;
  automaticReasons: string[];
}

export type BuildResult = { ok: true; quote: QuoteBreakdown; lines: PricedLine[] } | { ok: false; errors: string[]; needs?: string };

export async function buildQuote(orgId: string, items: CartItemInput[], delivery: DeliveryInput, offer?: StoredOffer | null, sql: DbLike = db()): Promise<BuildResult> {
  if (!items.length) return { ok: false, errors: ["El presupuesto no tiene productos"] };
  const { lines, errors } = await priceLines(orgId, items, sql);
  if (errors.length) return { ok: false, errors };
  const unavailable = lines.filter((l) => !l.available);
  if (unavailable.length) return { ok: false, errors: unavailable.map((l) => `Sin stock suficiente: ${l.product.name}${l.variantName ? ` (${l.variantName})` : ""}`) };

  const settings = await loadNegotiationSettings(orgId, sql);
  const { units, auto } = finalUnitPrices(lines, settings, offer);
  const qLines = lines.map((l) => {
    const unit = units[l.key] ?? l.unitCents;
    return {
      key: l.key,
      productId: l.product.id,
      variantId: l.variantId,
      name: l.variantName ? `${l.product.name} · ${l.variantName}` : l.product.name,
      reference: l.product.reference,
      quantity: l.quantity,
      listUnitCents: l.unitCents,
      unitCents: unit,
      discountCents: (l.unitCents - unit) * l.quantity,
      totalCents: unit * l.quantity,
      available: l.available,
    };
  });
  const subtotal = qLines.reduce((a, l) => a + l.listUnitCents * l.quantity, 0);
  const discount = qLines.reduce((a, l) => a + l.discountCents, 0);
  const net = subtotal - discount;

  if (delivery.deliveryType !== "pickup" && !delivery.postalCode) return { ok: false, errors: ["Falta el código postal"], needs: "postal_code" };
  const shipping = quoteShipping(
    {
      postalCode: delivery.postalCode ?? "",
      deliveryType: delivery.deliveryType,
      floor: delivery.floor,
      hasElevator: delivery.hasElevator,
      subtotalCents: net,
      lines: lines.map((l) => ({
        quantity: l.quantity,
        unitPriceCents: units[l.key] ?? l.unitCents,
        productShippingCents: l.product.shippingCostCents,
        assemblyAvailable: l.product.assemblyAvailable,
        assemblyCostCents: l.product.assemblyCostCents,
        wantsAssembly: !!delivery.assembly,
      })),
    },
    await loadZones(orgId, sql),
  );
  if (!shipping.ok) return { ok: false, errors: [shipping.message], needs: shipping.reason };
  const reasons = [...auto.automaticReasons];
  if (settings.freeShippingAboveCents && net >= settings.freeShippingAboveCents && shipping.shippingCents > 0) {
    shipping.totalCents -= shipping.shippingCents;
    shipping.shippingCents = 0;
    shipping.freeShippingApplied = true;
    reasons.push("Portes gratis por importe de compra");
  }
  const shippingCents = shipping.shippingCents + shipping.upstairsCents;
  return {
    ok: true,
    lines,
    quote: {
      lines: qLines,
      subtotalCents: subtotal,
      discountCents: discount,
      shipping,
      shippingCents,
      assemblyCents: shipping.assemblyCents,
      totalCents: net + shippingCents + shipping.assemblyCents,
      automaticReasons: reasons,
    },
  };
}

async function nextNumber(sql: DbLike, orgId: string, prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const [r] = await sql`select public.next_counter(${orgId}, ${`${prefix}:${year}`}) as n`;
  return `${prefix}-${year}-${String(r.n).padStart(5, "0")}`;
}

export async function persistQuote(
  orgId: string,
  args: { customerId: string; conversationId: string | null; quote: QuoteBreakdown; delivery: DeliveryInput; byAi: boolean; createdBy?: string | null; validDays?: number; status?: "sent" | "draft" | "pending_approval" },
): Promise<{ id: string; number: string }> {
  return db().begin(async (tx: Tx) => {
    const number = await nextNumber(tx, orgId, "P");
    const q = args.quote;
    const [row] = await tx`
      insert into quotes(org_id, number, customer_id, conversation_id, status, subtotal_cents, discount_cents, shipping_cents, assembly_cents,
                         total_cents, delivery_type, postal_code, valid_until, created_by_ai, created_by)
      values (${orgId}, ${number}, ${args.customerId}, ${args.conversationId}, ${args.status ?? "sent"}, ${q.subtotalCents}, ${q.discountCents},
              ${q.shippingCents}, ${q.assemblyCents}, ${q.totalCents}, ${args.delivery.deliveryType}, ${args.delivery.postalCode ?? null},
              current_date + ${args.validDays ?? 7}::int, ${args.byAi}, ${args.createdBy ?? null})
      returning id`;
    for (const l of q.lines) {
      await tx`insert into quote_items(org_id, quote_id, product_id, variant_id, name, reference, quantity, unit_price_cents, discount_cents, total_cents)
        values (${orgId}, ${row.id}, ${l.productId}, ${l.variantId}, ${l.name}, ${l.reference}, ${l.quantity}, ${l.listUnitCents}, ${l.discountCents}, ${l.totalCents})`;
    }
    return { id: row.id as string, number };
  });
}

export interface AddressInput {
  recipientName: string;
  line1: string;
  line2?: string | null;
  city: string;
  province?: string | null;
  postalCode: string;
  floor?: string | null;
  hasElevator?: boolean | null;
  notes?: string | null;
}

/**
 * Convierte un presupuesto en pedido. Revalida precios y stock contra la BD
 * (por si el precio cambió durante la conversación) y reserva la franja.
 */
export async function createOrderFromQuote(
  orgId: string,
  quoteId: string,
  args: { address: AddressInput | null; slotId?: string | null; requireConfirmation: boolean; byAi: boolean },
): Promise<{ ok: true; orderId: string; number: string; totalCents: number; status: string; priceChanged: boolean; slotBooked: boolean } | { ok: false; error: string }> {
  const sql = db();
  const [quote] = await sql`select * from quotes where id = ${quoteId} and org_id = ${orgId}`;
  if (!quote) return { ok: false, error: "Presupuesto no encontrado" };
  if (!["sent", "draft", "accepted"].includes(quote.status)) return { ok: false, error: `El presupuesto está ${quote.status}` };
  if (quote.valid_until && new Date(quote.valid_until) < new Date(new Date().toDateString())) return { ok: false, error: "El presupuesto ha caducado" };
  const existing = await sql`select id, number, total_cents, status from orders where quote_id = ${quoteId} and status <> 'cancelled'`;
  if (existing.length) return { ok: true, orderId: existing[0].id, number: existing[0].number, totalCents: existing[0].total_cents, status: existing[0].status, priceChanged: false, slotBooked: false };

  const items = (await sql`select * from quote_items where quote_id = ${quoteId}`) as unknown as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  // Revalidación: precio vigente y stock
  const recheck = await priceLines(orgId, items.map((i) => ({ productId: i.product_id, variantId: i.variant_id, quantity: i.quantity })));
  if (recheck.errors.length) return { ok: false, error: recheck.errors.join("; ") };
  const out = recheck.lines.filter((l) => !l.available);
  if (out.length) return { ok: false, error: `Sin stock: ${out.map((l) => l.product.name).join(", ")}` };
  // Si el PVP vigente ha subido respecto al presupuesto, el presupuesto (vigente) se respeta;
  // si ha bajado, el cliente se beneficia del precio menor.
  let priceChanged = false;
  const finalItems = items.map((i: Record<string, any>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const l = recheck.lines.find((x) => x.product.id === i.product_id && (x.variantId ?? null) === (i.variant_id ?? null))!;
    const quotedUnitNet = Math.round(i.total_cents / i.quantity);
    if (l.unitCents !== i.unit_price_cents) priceChanged = true;
    const unitNet = Math.min(quotedUnitNet, l.unitCents);
    return { product_id: i.product_id as string, variant_id: (i.variant_id ?? null) as string | null, name: i.name as string, reference: i.reference as string | null, quantity: i.quantity as number, unitNet, total: unitNet * i.quantity, list: i.unit_price_cents as number };
  });
  const net = finalItems.reduce((a, i) => a + i.total, 0);
  const subtotal = finalItems.reduce((a, i) => a + i.list * i.quantity, 0);
  const total = net + quote.shipping_cents + quote.assembly_cents;
  const status = args.requireConfirmation ? "pending_confirmation" : "pending_payment";

  const result = await sql.begin(async (tx: Tx) => {
    // Pedidos duplicados: el presupuesto se bloquea y se vuelve a comprobar dentro de la
    // transacción (dos peticiones simultáneas —IA y panel, o un doble clic— crean un solo pedido).
    await tx`select id from quotes where id = ${quoteId} for update`;
    const [dup] = await tx`select id, number from orders where quote_id = ${quoteId} and status <> 'cancelled' limit 1`;
    if (dup) return { orderId: dup.id as string, number: dup.number as string, slotBooked: false, duplicate: true };
    const number = await nextNumber(tx, orgId, "V");
    let slotBooked = false;
    let deliveryDate: string | null = null;
    if (args.slotId) {
      slotBooked = await bookSlot(orgId, args.slotId, tx);
      if (slotBooked) {
        const [s] = await tx`select to_char(date, 'YYYY-MM-DD') as d from delivery_slots where id = ${args.slotId}`;
        deliveryDate = s?.d ?? null;
      }
    }
    const [o] = await tx`
      insert into orders(org_id, number, customer_id, quote_id, conversation_id, status, subtotal_cents, discount_cents, shipping_cents,
                         assembly_cents, total_cents, delivery_type, delivery_address, delivery_slot_id, delivery_date, created_by_ai)
      values (${orgId}, ${number}, ${quote.customer_id}, ${quoteId}, ${quote.conversation_id}, ${status}, ${subtotal}, ${subtotal - net},
              ${quote.shipping_cents}, ${quote.assembly_cents}, ${total}, ${quote.delivery_type},
              ${args.address ? tx.json(args.address as never) : null}, ${slotBooked ? args.slotId! : null}, ${deliveryDate}, ${args.byAi})
      returning id`;
    for (const i of finalItems) {
      await tx`insert into order_items(org_id, order_id, product_id, variant_id, name, reference, quantity, unit_price_cents, discount_cents, total_cents)
        values (${orgId}, ${o.id}, ${i.product_id}, ${i.variant_id}, ${i.name}, ${i.reference}, ${i.quantity}, ${i.list}, ${(i.list - i.unitNet) * i.quantity}, ${i.total})`;
      // descuenta stock de forma atómica
      if (i.variant_id) await tx`update product_variants set stock = stock - ${i.quantity} where id = ${i.variant_id}`;
      else await tx`update products set stock = stock - ${i.quantity} where id = ${i.product_id}`;
    }
    await tx`update quotes set status = 'accepted' where id = ${quoteId}`;
    await tx`insert into order_events(org_id, order_id, status, note) values (${orgId}, ${o.id}, ${status}, ${args.byAi ? "Creado por el asistente" : "Creado por el equipo"})`;
    if (args.address) {
      await tx`insert into customer_addresses(org_id, customer_id, recipient_name, line1, line2, city, province, postal_code, floor, has_elevator, notes)
        values (${orgId}, ${quote.customer_id}, ${args.address.recipientName}, ${args.address.line1}, ${args.address.line2 ?? null}, ${args.address.city},
                ${args.address.province ?? null}, ${args.address.postalCode}, ${args.address.floor ?? null}, ${args.address.hasElevator ?? null}, ${args.address.notes ?? null})`;
    }
    return { orderId: o.id as string, number, slotBooked, duplicate: false };
  });
  if (result.duplicate) {
    const [o] = await sql`select total_cents, status from orders where id = ${result.orderId}`;
    return { ok: true, orderId: result.orderId, number: result.number, totalCents: o.total_cents, status: o.status, priceChanged: false, slotBooked: false };
  }
  return { ok: true, orderId: result.orderId, number: result.number, slotBooked: result.slotBooked, totalCents: total, status, priceChanged };
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending_confirmation: "Pendiente de confirmación",
  pending_payment: "Pendiente de pago",
  paid: "Pagado",
  confirmed: "Confirmado",
  preparing: "En preparación",
  shipped: "En reparto",
  delivered: "Entregado",
  cancelled: "Cancelado",
  returned: "Devuelto",
};

const TRANSITIONS: Record<string, string[]> = {
  pending_confirmation: ["pending_payment", "confirmed", "cancelled"],
  pending_payment: ["paid", "confirmed", "cancelled"],
  paid: ["confirmed", "preparing", "shipped", "cancelled", "returned"],
  confirmed: ["paid", "preparing", "shipped", "cancelled"],
  preparing: ["shipped", "cancelled"],
  shipped: ["delivered", "returned"],
  delivered: ["returned"],
  cancelled: [],
  returned: [],
};

export function canTransition(from: string, to: string): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export async function changeOrderStatus(orgId: string, orderId: string, to: string, opts: { note?: string; actorId?: string | null } = {}): Promise<{ from: string; to: string }> {
  return db().begin(async (tx: Tx) => {
    const [o] = await tx`select status, delivery_slot_id from orders where id = ${orderId} and org_id = ${orgId} for update`;
    if (!o) throw new Error("Pedido no encontrado");
    if (!canTransition(o.status, to)) throw new Error(`Transición no permitida: ${o.status} → ${to}`);
    await tx`update orders set status = ${to} where id = ${orderId}`;
    if (to === "cancelled") {
      const items = await tx`select * from order_items where order_id = ${orderId}`;
      for (const i of items) {
        if (i.variant_id) await tx`update product_variants set stock = stock + ${i.quantity} where id = ${i.variant_id}`;
        else if (i.product_id) await tx`update products set stock = stock + ${i.quantity} where id = ${i.product_id}`;
      }
      if (o.delivery_slot_id) await tx`update delivery_slots set booked = greatest(booked - 1, 0) where id = ${o.delivery_slot_id}`;
    }
    await tx`insert into order_events(org_id, order_id, status, note, actor_id) values (${orgId}, ${orderId}, ${to}, ${opts.note ?? null}, ${opts.actorId ?? null})`;
    return { from: o.status as string, to };
  });
}

/** Marca un pago como cobrado (webhook de Stripe o registro manual). Idempotente. */
export async function markPaymentPaid(orgId: string, paymentId: string, extra: { paymentIntent?: string | null } = {}): Promise<{ orderId: string; alreadyPaid: boolean } | null> {
  return db().begin(async (tx: Tx) => {
    const [p] = await tx`select * from payments where id = ${paymentId} and org_id = ${orgId} for update`;
    if (!p) return null;
    if (p.status === "paid") return { orderId: p.order_id, alreadyPaid: true };
    await tx`update payments set status = 'paid', paid_at = now(), stripe_payment_intent = ${extra.paymentIntent ?? null} where id = ${paymentId}`;
    const [o] = await tx`select status from orders where id = ${p.order_id} for update`;
    await tx`update orders set payment_status = 'paid', status = case when status in ('pending_payment','pending_confirmation','confirmed') then 'paid' else status end where id = ${p.order_id}`;
    await tx`insert into order_events(org_id, order_id, status, note) values (${orgId}, ${p.order_id}, 'paid', ${`Pago recibido (${p.provider})`})`;
    const year = new Date().getFullYear();
    const [n] = await tx`select public.next_counter(${orgId}, ${`F:${year}`}) as n`;
    const [order] = await tx`select * from orders where id = ${p.order_id}`;
    const items = await tx`select name, reference, quantity, unit_price_cents, discount_cents, total_cents from order_items where order_id = ${p.order_id}`;
    await tx`insert into invoices(org_id, order_id, number, total_cents, data) values (${orgId}, ${p.order_id}, ${`F-${year}-${String(n.n).padStart(5, "0")}`},
      ${order.total_cents}, ${tx.json({ items, shipping_cents: order.shipping_cents, assembly_cents: order.assembly_cents, discount_cents: order.discount_cents } as never)})`;
    void o;
    return { orderId: p.order_id as string, alreadyPaid: false };
  });
}
