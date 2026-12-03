import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Badge, Empty, Input, LinkButton, Page, Select, Table, Td, Th, buttonClass } from "@/components/ui";
import { SalesHeader } from "@/components/sales/header";
import { ORDER_TONE, PAYMENT_STATUS, customerName } from "@/components/sales/labels";
import { ORDER_STATUS_LABEL } from "@/domain/sales/orders";
import { dateOnly, formatMoney, relTime } from "@/lib/format";

export const metadata = { title: "Pedidos" };
const PAGE = 50;

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; pay?: string; p?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const sql = db();
  const q = (sp.q ?? "").trim();
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const page = Math.max(1, Number(sp.p) || 1);
  const status = sp.status && ORDER_STATUS_LABEL[sp.status] ? sp.status : null;
  const pay = sp.pay && PAYMENT_STATUS[sp.pay] ? sp.pay : null;
  const where = sql`o.org_id = ${ctx.orgId}
    ${status ? sql`and o.status = ${status}` : sql``}
    ${pay ? sql`and o.payment_status = ${pay}` : sql``}
    ${q ? sql`and (o.number ilike ${like} or cu.name ilike ${like} or cu.profile_name ilike ${like} or cu.wa_id ilike ${like})` : sql``}`;
  const [{ total, amount }] = await sql`select count(*)::int total, coalesce(sum(o.total_cents),0)::bigint amount from orders o join customers cu on cu.id = o.customer_id where ${where}`;
  const rows = await sql`select o.id, o.number, o.status, o.payment_status, o.total_cents, o.created_at, o.delivery_date, o.created_by_ai,
      cu.name, cu.profile_name, cu.wa_id, (select count(*)::int from order_items i where i.order_id = o.id) as items
    from orders o join customers cu on cu.id = o.customer_id where ${where} order by o.created_at desc limit ${PAGE} offset ${(page - 1) * PAGE}`;
  const qs = (o: Record<string, string | undefined>) => `/sales?${new URLSearchParams(Object.entries({ q, status: status ?? undefined, pay: pay ?? undefined, ...o }).filter(([, v]) => v) as [string, string][])}`;
  return (
    <>
      <SalesHeader orgId={ctx.orgId} active="/sales" />
      <Page className="grid gap-4">
        <form className="flex flex-wrap gap-2">
          <Input name="q" defaultValue={q} placeholder="Nº de pedido, cliente o teléfono" className="w-72" />
          <Select name="status" defaultValue={status ?? ""} className="w-52">
            <option value="">Cualquier estado</option>
            {Object.entries(ORDER_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Select name="pay" defaultValue={pay ?? ""} className="w-44">
            <option value="">Cualquier cobro</option>
            {Object.entries(PAYMENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <button className={buttonClass("secondary")}>Filtrar</button>
          {total > 0 && <span className="ml-auto self-center text-[12.5px] text-ink-2 tabular">{total} pedidos · {formatMoney(Number(amount), ctx.org.currency)}</span>}
        </form>
        {rows.length === 0 ? (
          <Empty title={q || status || pay ? "Ningún pedido coincide" : "Todavía no hay pedidos"}>
            Los pedidos se crean desde un presupuesto, ya sea por la IA en la conversación (con los datos de entrega confirmados por el cliente) o desde la ficha del presupuesto.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr><Th>Pedido</Th><Th>Cliente</Th><Th>Estado</Th><Th>Cobro</Th><Th>Entrega</Th><Th className="text-right">Total</Th></tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id} className="hover:bg-subtle/50">
                  <Td>
                    <Link href={`/sales/orders/${o.id}`} className="font-medium tabular hover:underline">{o.number}</Link>
                    <p className="text-[12px] text-ink-3">{relTime(o.created_at)} · {o.items} {o.items === 1 ? "artículo" : "artículos"}{o.created_by_ai ? " · IA" : ""}</p>
                  </Td>
                  <Td>{customerName(o)}</Td>
                  <Td><Badge tone={ORDER_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Badge></Td>
                  <Td className="text-ink-2">{PAYMENT_STATUS[o.payment_status]}</Td>
                  <Td className="text-ink-2 tabular">{o.delivery_date ? dateOnly(o.delivery_date) : "—"}</Td>
                  <Td className="text-right font-medium tabular">{formatMoney(o.total_cents, ctx.org.currency)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {total > PAGE && (
          <div className="flex items-center justify-between text-[12.5px] text-ink-2">
            <span>{(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} de {total}</span>
            <div className="flex gap-2">
              {page > 1 && <LinkButton size="sm" href={qs({ p: String(page - 1) })}>Anterior</LinkButton>}
              {page * PAGE < total && <LinkButton size="sm" href={qs({ p: String(page + 1) })}>Siguiente</LinkButton>}
            </div>
          </div>
        )}
      </Page>
    </>
  );
}
