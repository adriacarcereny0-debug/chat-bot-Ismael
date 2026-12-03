import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Badge, Empty, Page, Table, Td, Th } from "@/components/ui";
import { SalesHeader } from "@/components/sales/header";
import { RETURN_STATUS, customerName } from "@/components/sales/labels";
import { formatMoney, relTime } from "@/lib/format";

export const metadata = { title: "Devoluciones" };

export default async function ReturnsPage() {
  const ctx = await requirePage("viewer");
  const rows = await db()`select r.*, o.number, o.total_cents, cu.name, cu.profile_name, cu.wa_id
    from returns r join orders o on o.id = r.order_id join customers cu on cu.id = o.customer_id
    where r.org_id = ${ctx.orgId} order by (r.status in ('requested','approved','received')) desc, r.created_at desc limit 200`;
  return (
    <>
      <SalesHeader orgId={ctx.orgId} active="/sales/returns" />
      <Page>
        {rows.length === 0 ? (
          <Empty title="Sin devoluciones">Se registran desde la ficha de cada pedido.</Empty>
        ) : (
          <Table>
            <thead><tr><Th>Pedido</Th><Th>Cliente</Th><Th>Motivo</Th><Th>Estado</Th><Th className="text-right">Reembolso</Th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-subtle/50">
                  <Td><Link href={`/sales/orders/${r.order_id}`} className="font-medium tabular hover:underline">{r.number}</Link><p className="text-[12px] text-ink-3">{relTime(r.created_at)}</p></Td>
                  <Td>{customerName(r)}</Td>
                  <Td className="max-w-sm truncate text-ink-2">{r.reason}</Td>
                  <Td><Badge tone={r.status === "refunded" ? "accent" : r.status === "rejected" ? "neutral" : "warn"}>{RETURN_STATUS[r.status]}</Badge></Td>
                  <Td className="text-right tabular">{r.refund_cents != null ? formatMoney(r.refund_cents, ctx.org.currency) : "—"}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Page>
    </>
  );
}
