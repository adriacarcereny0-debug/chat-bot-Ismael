import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Checkbox, Field, Input, LinkButton, Notice, Page, PageHeader, Select, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { ORDER_TONE, PAYMENT_STATUS, DELIVERY_TYPE, PROVIDER, RETURN_STATUS, customerName } from "@/components/sales/labels";
import { ORDER_STATUS_LABEL, canTransition } from "@/domain/sales/orders";
import { dateOnly, dateTime, formatMoney } from "@/lib/format";
import { isWindowOpen } from "@/whatsapp/window";
import { createReturn, registerManualPayment, sendPaymentLink, setOrderStatus, updateOrderDelivery, updateReturn } from "@/server/actions/sales";

export const metadata = { title: "Pedido" };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sql = db();
  const [o] = await sql`select o.*, cu.name, cu.profile_name, cu.wa_id, cu.email, c.last_inbound_at, q.number as quote_number,
      s.date as slot_date, to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI') as slot_label
    from orders o join customers cu on cu.id = o.customer_id left join conversations c on c.id = o.conversation_id
    left join quotes q on q.id = o.quote_id left join delivery_slots s on s.id = o.delivery_slot_id
    where o.id = ${id} and o.org_id = ${ctx.orgId}`;
  if (!o) notFound();
  const [items, events, payments, invoices, returns] = await Promise.all([
    sql`select * from order_items where order_id = ${o.id} order by name`,
    sql`select e.*, coalesce(pr.full_name, pr.email) as actor from order_events e left join profiles pr on pr.user_id = e.actor_id where e.order_id = ${o.id} order by e.created_at desc`,
    sql`select * from payments where order_id = ${o.id} order by created_at desc`,
    sql`select id, number, issued_at, total_cents from invoices where order_id = ${o.id} order by issued_at`,
    sql`select * from returns where order_id = ${o.id} order by created_at desc`,
  ]);
  const cur = ctx.org.currency;
  const m = (c: number) => formatMoney(c, cur);
  const agent = can(ctx, "agent");
  const manager = can(ctx, "manager");
  const next = Object.keys(ORDER_STATUS_LABEL).filter((s) => canTransition(o.status, s) && s !== "paid");
  const windowOpen = !!o.conversation_id && isWindowOpen(o.last_inbound_at);
  const addr = (o.delivery_address ?? {}) as Record<string, string | boolean | null>;
  const pendingStripe = payments.find((p) => p.provider === "stripe" && p.status === "pending");
  const closed = ["cancelled", "returned"].includes(o.status);
  return (
    <>
      <PageHeader
        title={<span className="flex items-center gap-2.5"><span className="tabular">{o.number}</span><Badge tone={ORDER_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Badge></span>}
        description={<>
          {customerName(o)} · {dateTime(o.created_at, ctx.org.timezone)}{o.created_by_ai ? " · creado por la IA" : ""}
          {o.quote_number && <> · presupuesto <Link className="underline" href={`/sales/quotes/${o.quote_id}`}>{o.quote_number}</Link></>}
        </>}
        actions={<>
          {o.conversation_id && <LinkButton href={`/inbox/${o.conversation_id}`}>Conversación</LinkButton>}
          <LinkButton href={`/crm/${o.customer_id}`} variant="ghost">Cliente</LinkButton>
        </>}
      />
      <Page className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 content-start gap-6">
          <Table>
            <thead><tr><Th>Artículo</Th><Th className="text-right">Cant.</Th><Th className="text-right">Precio</Th><Th className="text-right">Dto.</Th><Th className="text-right">Importe</Th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <Td>{i.product_id ? <Link href={`/products/${i.product_id}`} className="hover:underline">{i.name}</Link> : i.name}<p className="text-[12px] text-ink-3">{i.reference}</p></Td>
                  <Td className="text-right tabular">{i.quantity}</Td>
                  <Td className="text-right tabular">{m(i.unit_price_cents)}</Td>
                  <Td className="text-right text-ink-2 tabular">{i.discount_cents ? `−${m(i.discount_cents)}` : "—"}</Td>
                  <Td className="text-right tabular">{m(i.total_cents)}</Td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-[13px]">
              <tr><Td colSpan={4} className="text-right text-ink-2">Subtotal</Td><Td className="text-right tabular">{m(o.subtotal_cents)}</Td></tr>
              {o.discount_cents > 0 && <tr><Td colSpan={4} className="text-right text-ink-2">Descuento</Td><Td className="text-right tabular">−{m(o.discount_cents)}</Td></tr>}
              <tr><Td colSpan={4} className="text-right text-ink-2">Envío{o.delivery_type ? ` (${DELIVERY_TYPE[o.delivery_type]})` : ""}</Td><Td className="text-right tabular">{o.shipping_cents ? m(o.shipping_cents) : "Gratis"}</Td></tr>
              {o.assembly_cents > 0 && <tr><Td colSpan={4} className="text-right text-ink-2">Montaje</Td><Td className="text-right tabular">{m(o.assembly_cents)}</Td></tr>}
              <tr><Td colSpan={4} className="text-right font-medium">Total (IVA incl.)</Td><Td className="text-right font-semibold tabular">{m(o.total_cents)}</Td></tr>
            </tfoot>
          </Table>

          <section className="grid gap-3">
            <h2 className="text-[13.5px] font-semibold">Cobro</h2>
            <p className="text-[13px] text-ink-2">Estado: <span className="font-medium text-ink">{PAYMENT_STATUS[o.payment_status]}</span></p>
            {payments.length > 0 && (
              <Table>
                <thead><tr><Th>Método</Th><Th>Estado</Th><Th>Fecha</Th><Th className="text-right">Importe</Th></tr></thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <Td>{PROVIDER[p.provider]}{p.url && p.status === "pending" && <a href={p.url} target="_blank" rel="noreferrer" className="ml-2 text-[12px] text-accent hover:underline">enlace</a>}</Td>
                      <Td className="text-ink-2">{({ pending: "Pendiente", paid: "Cobrado", failed: "Fallido", expired: "Caducado", refunded: "Reembolsado" } as Record<string, string>)[p.status]}</Td>
                      <Td className="text-ink-2 tabular">{dateTime(p.paid_at ?? p.created_at, ctx.org.timezone)}</Td>
                      <Td className="text-right tabular">{m(p.amount_cents)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {invoices.length > 0 && (
              <p className="text-[13px]">Factura{invoices.length > 1 ? "s" : ""}: {invoices.map((f, i) => (
                <span key={f.id}>{i > 0 && ", "}<Link href={`/print/invoice/${f.id}`} target="_blank" className="font-medium tabular text-accent hover:underline">{f.number}</Link></span>
              ))}</p>
            )}
            {agent && !closed && o.payment_status !== "paid" && (
              <div className="grid gap-4 md:grid-cols-2">
                <ActionForm action={sendPaymentLink} className="grid content-start gap-2 rounded-md border border-line p-3">
                  <input type="hidden" name="order_id" value={o.id} />
                  <p className="text-[13px] font-medium">Enlace de pago con tarjeta</p>
                  <p className="text-[12px] text-ink-3">Stripe Checkout por el importe exacto del pedido. {pendingStripe ? "Ya hay un enlace pendiente; se reutiliza si sigue vigente." : ""}</p>
                  <Checkbox name="send" defaultChecked={windowOpen} disabled={!windowOpen} label="Enviarlo por WhatsApp" hint={windowOpen ? undefined : "Ventana de 24 h cerrada: cópialo y envíalo con una plantilla."} />
                  <div><SubmitButton variant="secondary" size="sm" pendingText="Generando…">Generar enlace</SubmitButton></div>
                </ActionForm>
                {manager && (
                  <ActionForm action={registerManualPayment} className="grid content-start gap-2 rounded-md border border-line p-3">
                    <input type="hidden" name="order_id" value={o.id} />
                    <p className="text-[13px] font-medium">Registrar cobro manual</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Select name="method" defaultValue="transfer"><option value="transfer">Transferencia</option><option value="cash">Efectivo</option></Select>
                      <Input name="amount" inputMode="decimal" defaultValue={(o.total_cents / 100).toFixed(2).replace(".", ",")} aria-label="Importe" />
                    </div>
                    <Checkbox name="notify" defaultChecked={windowOpen} disabled={!windowOpen} label="Avisar al cliente" />
                    <div><SubmitButton variant="secondary" size="sm">Registrar y emitir factura</SubmitButton></div>
                  </ActionForm>
                )}
              </div>
            )}
          </section>

          <section className="grid gap-3">
            <h2 className="text-[13.5px] font-semibold">Devoluciones</h2>
            {returns.length === 0 && <p className="text-[13px] text-ink-3">Sin devoluciones.</p>}
            {returns.map((r) => (
              <div key={r.id} className="grid gap-2 rounded-md border border-line p-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-2"><Badge tone={r.status === "rejected" ? "neutral" : r.status === "refunded" ? "accent" : "warn"}>{RETURN_STATUS[r.status]}</Badge><span className="text-ink-3">{dateOnly(r.created_at)}</span>{r.refund_cents != null && <span className="tabular">Reembolso {m(r.refund_cents)}</span>}</div>
                <p className="whitespace-pre-wrap">{r.reason}</p>
                {manager && !["rejected", "refunded"].includes(r.status) && (
                  <ActionForm action={updateReturn} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="return_id" value={r.id} />
                    <Field label="Nuevo estado"><Select name="status" defaultValue={r.status === "requested" ? "approved" : r.status === "approved" ? "received" : "refunded"} className="w-40">
                      {["approved", "rejected", "received", "refunded"].map((s) => <option key={s} value={s}>{RETURN_STATUS[s]}</option>)}
                    </Select></Field>
                    <Field label="Reembolso (€)"><Input name="refund" inputMode="decimal" className="w-28" placeholder={(o.total_cents / 100).toFixed(2).replace(".", ",")} /></Field>
                    <SubmitButton variant="secondary" size="sm">Actualizar</SubmitButton>
                  </ActionForm>
                )}
              </div>
            ))}
            {agent && ["paid", "confirmed", "preparing", "shipped", "delivered"].includes(o.status) && (
              <ActionForm action={createReturn} resetOnSuccess className="grid gap-2">
                <input type="hidden" name="order_id" value={o.id} />
                <Textarea name="reason" rows={2} placeholder="Motivo de la devolución o incidencia (daños, talla, desistimiento…)" />
                <div><SubmitButton variant="secondary" size="sm">Registrar devolución</SubmitButton></div>
              </ActionForm>
            )}
          </section>
        </div>

        <aside className="grid content-start gap-6 text-[13px]">
          {agent && next.length > 0 && (
            <ActionForm action={setOrderStatus} className="grid gap-2">
              <h2 className="text-[13.5px] font-semibold">Estado</h2>
              <input type="hidden" name="order_id" value={o.id} />
              <Select name="status" defaultValue={next[0]}>
                {next.map((s) => <option key={s} value={s}>{ORDER_STATUS_LABEL[s]}</option>)}
              </Select>
              <Input name="note" placeholder="Nota interna (opcional)" />
              <Checkbox name="notify" defaultChecked={windowOpen} disabled={!windowOpen} label="Avisar al cliente por WhatsApp" hint={windowOpen ? undefined : o.conversation_id ? "Ventana de 24 h cerrada" : "Sin conversación"} />
              <div><SubmitButton size="sm">Cambiar estado</SubmitButton></div>
            </ActionForm>
          )}

          <div className="grid gap-1.5">
            <h2 className="text-[13.5px] font-semibold">Entrega</h2>
            <p>{o.delivery_type ? DELIVERY_TYPE[o.delivery_type] : "—"}</p>
            {addr.line1 && (
              <address className="text-ink-2 not-italic">
                {addr.recipientName as string}<br />
                {addr.line1 as string}{addr.line2 ? `, ${addr.line2}` : ""}<br />
                {addr.postalCode as string} {addr.city as string}{addr.province ? ` (${addr.province})` : ""}
                {addr.floor && <><br />Piso {addr.floor as string}{addr.hasElevator === true ? " · con ascensor" : addr.hasElevator === false ? " · sin ascensor" : ""}</>}
                {addr.notes && <><br />{addr.notes as string}</>}
              </address>
            )}
            {o.slot_date && <p className="text-ink-2">Franja reservada: {dateOnly(o.slot_date)} {o.slot_label ?? ""}</p>}
          </div>

          {agent && !closed && (
            <ActionForm action={updateOrderDelivery} className="grid gap-2">
              <input type="hidden" name="order_id" value={o.id} />
              <Field label="Fecha de entrega confirmada"><Input type="date" name="delivery_date" defaultValue={o.delivery_date ? new Date(o.delivery_date).toISOString().slice(0, 10) : ""} /></Field>
              <Field label="Seguimiento / transportista"><Input name="tracking_note" defaultValue={o.tracking_note ?? ""} /></Field>
              <Field label="Notas internas"><Textarea name="notes" rows={2} defaultValue={o.notes ?? ""} /></Field>
              <Checkbox name="notify" disabled={!windowOpen} label="Confirmar la fecha al cliente" />
              <div><SubmitButton variant="secondary" size="sm">Guardar</SubmitButton></div>
            </ActionForm>
          )}

          <div className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Historial</h2>
            <ol className="grid gap-2.5 border-l border-line pl-3">
              {events.map((e) => (
                <li key={e.id}>
                  <p>{ORDER_STATUS_LABEL[e.status] ?? e.status}{e.notified_customer && <span className="text-ink-3"> · cliente avisado</span>}</p>
                  <p className="text-[12px] text-ink-3">{dateTime(e.created_at, ctx.org.timezone)}{e.actor ? ` · ${e.actor}` : ""}</p>
                  {e.note && <p className="text-[12px] text-ink-2">{e.note}</p>}
                </li>
              ))}
            </ol>
          </div>
          {!windowOpen && o.conversation_id && <Notice tone="warn">La ventana de 24 h está cerrada: los avisos automáticos no se enviarán. Usa una plantilla desde la conversación.</Notice>}
        </aside>
      </Page>
    </>
  );
}
