import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Field, Input, LinkButton, Notice, Page, PageHeader, Select, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { DELIVERY_TYPE, QUOTE_STATUS, customerName } from "@/components/sales/labels";
import { dateOnly, dateTime, formatMoney } from "@/lib/format";
import { quoteOp } from "@/server/actions/sales";

export const metadata = { title: "Presupuesto" };

export default async function QuotePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sql = db();
  const [q] = await sql`select q.*, cu.name, cu.profile_name, cu.wa_id from quotes q join customers cu on cu.id = q.customer_id where q.id = ${id} and q.org_id = ${ctx.orgId}`;
  if (!q) notFound();
  const [items, orders, [lastAddr]] = await Promise.all([
    sql`select * from quote_items where quote_id = ${q.id} order by name`,
    sql`select id, number from orders where quote_id = ${q.id}`,
    sql`select * from customer_addresses where customer_id = ${q.customer_id} order by created_at desc limit 1`,
  ]);
  const m = (c: number) => formatMoney(c, ctx.org.currency);
  const agent = can(ctx, "agent");
  const open = !["cancelled", "expired"].includes(q.status) && orders.length === 0;
  const st = QUOTE_STATUS[q.status];
  const addr = (q.address ?? {}) as Record<string, string | boolean | null>;
  return (
    <>
      <PageHeader
        title={<span className="flex items-center gap-2.5"><span className="tabular">{q.number}</span><Badge tone={st.tone}>{st.label}</Badge></span>}
        description={<>{customerName(q)} · {dateTime(q.created_at, ctx.org.timezone)}{q.created_by_ai ? " · generado por la IA" : ""}{q.valid_until ? ` · válido hasta ${dateOnly(q.valid_until)}` : ""}</>}
        actions={<>
          {q.conversation_id && <LinkButton href={`/inbox/${q.conversation_id}`}>Conversación</LinkButton>}
          <LinkButton href={`/sales/quotes`} variant="ghost">Volver</LinkButton>
        </>}
      />
      <Page className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 content-start gap-4">
          {q.status === "pending_approval" && <Notice tone="warn" title="Requiere aprobación">Este presupuesto supera el umbral de autonomía de la IA. El cliente no lo considera definitivo hasta que lo apruebes.</Notice>}
          {orders.map((o) => <Notice key={o.id} tone="accent">Convertido en el pedido <Link href={`/sales/orders/${o.id}`} className="font-medium underline">{o.number}</Link>.</Notice>)}
          <Table>
            <thead><tr><Th>Artículo</Th><Th className="text-right">Cant.</Th><Th className="text-right">Precio</Th><Th className="text-right">Dto.</Th><Th className="text-right">Importe</Th></tr></thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <Td>{i.name}<p className="text-[12px] text-ink-3">{i.reference}</p></Td>
                  <Td className="text-right tabular">{i.quantity}</Td>
                  <Td className="text-right tabular">{m(i.unit_price_cents)}</Td>
                  <Td className="text-right text-ink-2 tabular">{i.discount_cents ? `−${m(i.discount_cents)}` : "—"}</Td>
                  <Td className="text-right tabular">{m(i.total_cents)}</Td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><Td colSpan={4} className="text-right text-ink-2">Subtotal</Td><Td className="text-right tabular">{m(q.subtotal_cents)}</Td></tr>
              {q.discount_cents > 0 && <tr><Td colSpan={4} className="text-right text-ink-2">Descuento</Td><Td className="text-right tabular">−{m(q.discount_cents)}</Td></tr>}
              <tr><Td colSpan={4} className="text-right text-ink-2">Envío{q.delivery_type ? ` (${DELIVERY_TYPE[q.delivery_type]}${q.postal_code ? ` · CP ${q.postal_code}` : ""})` : ""}</Td><Td className="text-right tabular">{q.shipping_cents ? m(q.shipping_cents) : "Gratis"}</Td></tr>
              {q.assembly_cents > 0 && <tr><Td colSpan={4} className="text-right text-ink-2">Montaje</Td><Td className="text-right tabular">{m(q.assembly_cents)}</Td></tr>}
              <tr><Td colSpan={4} className="text-right font-medium">Total (IVA incl.)</Td><Td className="text-right font-semibold tabular">{m(q.total_cents)}</Td></tr>
            </tfoot>
          </Table>
          {q.notes && <p className="text-[13px] whitespace-pre-wrap text-ink-2">{q.notes}</p>}
        </div>
        {agent && open && (
          <aside className="grid content-start gap-6">
            {q.status === "pending_approval" && can(ctx, "manager") && (
              <ActionForm action={quoteOp} className="grid gap-2">
                <input type="hidden" name="quote_id" value={q.id} />
                <input type="hidden" name="op" value="approve" />
                <p className="text-[13px] text-ink-2">Al aprobar se confirma el importe al cliente por WhatsApp (si la ventana de 24 h está abierta).</p>
                <div><SubmitButton size="sm">Aprobar presupuesto</SubmitButton></div>
              </ActionForm>
            )}
            {q.status !== "pending_approval" && <ActionForm action={quoteOp} className="grid gap-2">
              <h2 className="text-[13.5px] font-semibold">Convertir en pedido</h2>
              <p className="text-[12.5px] text-ink-2">Precios, stock y portes se recalculan con el catálogo actual. Si algo cambió, verás el aviso antes de crear el pedido.</p>
              <input type="hidden" name="quote_id" value={q.id} />
              <input type="hidden" name="op" value="order" />
              <Field label="Destinatario"><Input name="recipient" defaultValue={(addr.recipientName as string) ?? lastAddr?.recipient_name ?? q.name ?? q.profile_name ?? ""} required /></Field>
              <Field label="Dirección"><Input name="line1" defaultValue={(addr.line1 as string) ?? lastAddr?.line1 ?? ""} required /></Field>
              <div className="grid grid-cols-[110px_1fr] gap-2">
                <Field label="C. postal"><Input name="postal_code" defaultValue={q.postal_code ?? lastAddr?.postal_code ?? ""} required /></Field>
                <Field label="Ciudad"><Input name="city" defaultValue={(addr.city as string) ?? lastAddr?.city ?? ""} required /></Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Piso"><Input name="floor" defaultValue={lastAddr?.floor ?? ""} /></Field>
                <Field label="Ascensor"><Select name="elevator" defaultValue={lastAddr?.has_elevator == null ? "" : lastAddr.has_elevator ? "yes" : "no"}><option value="">Sin indicar</option><option value="yes">Sí</option><option value="no">No</option></Select></Field>
              </div>
              <Field label="Notas de entrega"><Textarea name="notes" rows={2} /></Field>
              <div><SubmitButton size="sm" pendingText="Creando…">Crear pedido</SubmitButton></div>
            </ActionForm>}
            <ActionForm action={quoteOp}>
              <input type="hidden" name="quote_id" value={q.id} />
              <input type="hidden" name="op" value="cancel" />
              <ConfirmSubmit variant="ghost" message="¿Anular este presupuesto? La IA dejará de ofrecerlo.">Anular presupuesto</ConfirmSubmit>
            </ActionForm>
          </aside>
        )}
      </Page>
    </>
  );
}
