import { db } from "@/lib/db";
import { PageHeader, Tabs } from "@/components/ui";

export async function SalesHeader({ orgId, active, actions }: { orgId: string; active: string; actions?: React.ReactNode }) {
  const [c] = await db()`select
    (select count(*)::int from quotes where org_id = ${orgId} and status = 'pending_approval') as quotes,
    (select count(*)::int from discount_requests where org_id = ${orgId} and status = 'pending') as discounts,
    (select count(*)::int from returns where org_id = ${orgId} and status in ('requested','approved','received')) as returns`;
  return (
    <PageHeader title="Ventas" description="Pedidos, presupuestos, cobros y devoluciones. Los importes se calculan siempre en el servidor a partir del catálogo." actions={actions}>
      <Tabs
        active={active}
        items={[
          { href: "/sales", label: "Pedidos" },
          { href: "/sales/quotes", label: "Presupuestos", count: c.quotes || undefined },
          { href: "/sales/discounts", label: "Descuentos", count: c.discounts || undefined },
          { href: "/sales/returns", label: "Devoluciones", count: c.returns || undefined },
        ]}
      />
    </PageHeader>
  );
}
