import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Badge, Empty, Page, Select, Table, Td, Th, buttonClass } from "@/components/ui";
import { SalesHeader } from "@/components/sales/header";
import { QUOTE_STATUS, customerName } from "@/components/sales/labels";
import { dateOnly, formatMoney, relTime } from "@/lib/format";

export const metadata = { title: "Presupuestos" };

export default async function QuotesPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const status = sp.status && QUOTE_STATUS[sp.status] ? sp.status : null;
  const sql = db();
  const rows = await sql`select q.id, q.number, q.status, q.total_cents, q.valid_until, q.created_at, q.created_by_ai, cu.name, cu.profile_name, cu.wa_id,
      (select o.id from orders o where o.quote_id = q.id limit 1) as order_id
    from quotes q join customers cu on cu.id = q.customer_id
    where q.org_id = ${ctx.orgId} and not cu.is_sandbox ${status ? sql`and q.status = ${status}` : sql``}
    order by (q.status = 'pending_approval') desc, q.created_at desc limit 200`;
  return (
    <>
      <SalesHeader orgId={ctx.orgId} active="/sales/quotes" />
      <Page className="grid gap-4">
        <form className="flex gap-2">
          <Select name="status" defaultValue={status ?? ""} className="w-56">
            <option value="">Todos los estados</option>
            {Object.entries(QUOTE_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
          <button className={buttonClass("secondary")}>Filtrar</button>
        </form>
        {rows.length === 0 ? (
          <Empty title="No hay presupuestos">La IA genera presupuestos con precios del catálogo cuando el cliente concreta productos y código postal.</Empty>
        ) : (
          <Table>
            <thead><tr><Th>Presupuesto</Th><Th>Cliente</Th><Th>Estado</Th><Th>Válido hasta</Th><Th className="text-right">Total</Th></tr></thead>
            <tbody>
              {rows.map((q) => (
                <tr key={q.id} className="hover:bg-subtle/50">
                  <Td>
                    <Link href={`/sales/quotes/${q.id}`} className="font-medium tabular hover:underline">{q.number}</Link>
                    <p className="text-[12px] text-ink-3">{relTime(q.created_at)}{q.created_by_ai ? " · IA" : ""}{q.order_id ? " · convertido en pedido" : ""}</p>
                  </Td>
                  <Td>{customerName(q)}</Td>
                  <Td><Badge tone={QUOTE_STATUS[q.status].tone}>{QUOTE_STATUS[q.status].label}</Badge></Td>
                  <Td className="text-ink-2 tabular">{q.valid_until ? dateOnly(q.valid_until) : "—"}</Td>
                  <Td className="text-right font-medium tabular">{formatMoney(q.total_cents, ctx.org.currency)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Page>
    </>
  );
}
