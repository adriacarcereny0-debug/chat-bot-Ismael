import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Checkbox, Empty, Field, Input, Page, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { SalesHeader } from "@/components/sales/header";
import { customerName } from "@/components/sales/labels";
import { formatMoney, relTime } from "@/lib/format";
import { isWindowOpen } from "@/whatsapp/window";
import { decideDiscount } from "@/server/actions/sales";

export const metadata = { title: "Peticiones de descuento" };

export default async function DiscountsPage() {
  const ctx = await requirePage("viewer");
  const sql = db();
  const pending = await sql`select d.*, cu.name, cu.profile_name, cu.wa_id, p.name as product_name, pp.min_price_cents, c.last_inbound_at
    from discount_requests d join customers cu on cu.id = d.customer_id join conversations c on c.id = d.conversation_id
    left join products p on p.id = d.product_id left join product_private pp on pp.product_id = d.product_id
    where d.org_id = ${ctx.orgId} and d.status = 'pending' order by d.created_at`;
  const done = await sql`select d.*, cu.name, cu.profile_name, cu.wa_id, p.name as product_name, coalesce(pr.full_name, pr.email) as decider
    from discount_requests d join customers cu on cu.id = d.customer_id left join products p on p.id = d.product_id left join profiles pr on pr.user_id = d.decided_by
    where d.org_id = ${ctx.orgId} and d.status <> 'pending' order by d.decided_at desc nulls last limit 50`;
  const m = (c: number | null) => (c == null ? "—" : formatMoney(c, ctx.org.currency));
  const manager = can(ctx, "manager");
  return (
    <>
      <SalesHeader orgId={ctx.orgId} active="/sales/discounts" />
      <Page className="grid gap-6">
        <p className="max-w-2xl text-[13px] text-ink-2">Cuando un cliente pide más de lo que la IA tiene autorizado, la conversación pasa a una persona y la petición aparece aquí. El precio que autorices se aplica a presupuesto y pedido durante 72 h; la IA no puede rebajarlo más.</p>
        {pending.length === 0 ? (
          <Empty title="Sin peticiones pendientes">Las reglas de negociación se configuran en Asistente IA → Negociación.</Empty>
        ) : (
          <div className="grid gap-3">
            {pending.map((d) => {
              const open = isWindowOpen(d.last_inbound_at);
              return (
                <div key={d.id} className="grid gap-4 rounded-lg border border-line p-4 lg:grid-cols-[minmax(0,1fr)_380px]">
                  <div className="grid content-start gap-1 text-[13px]">
                    <p className="font-medium">{customerName(d)} <span className="font-normal text-ink-3">· {relTime(d.created_at)}</span></p>
                    <p>{d.quantity > 1 ? `${d.quantity}× ` : ""}{d.product_name ?? "Pedido completo"}</p>
                    <dl className="mt-1 grid grid-cols-[140px_1fr] gap-y-0.5 text-ink-2">
                      <dt>Precio de lista</dt><dd className="tabular text-ink">{m(d.list_price_cents)}</dd>
                      <dt>Pide</dt><dd className="tabular text-ink">{d.requested_price_cents ? m(d.requested_price_cents) : d.requested_pct ? `${Number(d.requested_pct)} %` : "Sin cifra concreta"}</dd>
                      {manager && d.min_price_cents != null && <><dt>Mínimo configurado</dt><dd className="tabular">{m(d.min_price_cents * d.quantity)}</dd></>}
                    </dl>
                    <Link href={`/inbox/${d.conversation_id}`} className="mt-2 text-[12.5px] text-accent hover:underline">Abrir conversación</Link>
                  </div>
                  {manager ? (
                    <div className="grid content-start gap-3">
                      <ActionForm action={decideDiscount} className="grid gap-2">
                        <input type="hidden" name="request_id" value={d.id} />
                        <input type="hidden" name="decision" value="approve" />
                        <Field label="Precio total autorizado (€)" hint={d.quantity > 1 ? `Para ${d.quantity} unidades` : undefined}>
                          <Input name="approved_total" inputMode="decimal" defaultValue={d.requested_price_cents ? (d.requested_price_cents / 100).toFixed(2).replace(".", ",") : ""} required />
                        </Field>
                        <Checkbox name="notify" defaultChecked={open} disabled={!open} label="Comunicárselo al cliente" hint={open ? undefined : "Ventana de 24 h cerrada"} />
                        <div><SubmitButton size="sm">Autorizar</SubmitButton></div>
                      </ActionForm>
                      <ActionForm action={decideDiscount} className="grid gap-2">
                        <input type="hidden" name="request_id" value={d.id} />
                        <input type="hidden" name="decision" value="reject" />
                        <Textarea name="message" rows={2} disabled={!open} placeholder={open ? "Mensaje para el cliente (opcional)" : "Ventana cerrada: responde con plantilla desde la bandeja"} />
                        <div><SubmitButton variant="ghost" size="sm">Rechazar</SubmitButton></div>
                      </ActionForm>
                    </div>
                  ) : <p className="text-[12.5px] text-ink-3">Sólo responsables pueden decidir descuentos.</p>}
                </div>
              );
            })}
          </div>
        )}
        {done.length > 0 && (
          <section className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Resueltas</h2>
            <Table>
              <thead><tr><Th>Cliente</Th><Th>Producto</Th><Th className="text-right">Lista</Th><Th className="text-right">Autorizado</Th><Th>Decisión</Th></tr></thead>
              <tbody>
                {done.map((d) => (
                  <tr key={d.id}>
                    <Td>{customerName(d)}</Td>
                    <Td className="text-ink-2">{d.quantity > 1 ? `${d.quantity}× ` : ""}{d.product_name ?? "—"}</Td>
                    <Td className="text-right tabular">{m(d.list_price_cents)}</Td>
                    <Td className="text-right tabular">{m(d.approved_price_cents)}</Td>
                    <Td><Badge tone={d.status === "approved" ? "accent" : "neutral"}>{d.status === "approved" ? "Autorizado" : "Rechazado"}</Badge> <span className="text-[12px] text-ink-3">{d.decider ?? ""} · {relTime(d.decided_at)}</span></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </section>
        )}
      </Page>
    </>
  );
}
