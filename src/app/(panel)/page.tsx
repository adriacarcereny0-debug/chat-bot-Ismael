import Link from "next/link";
import { salesEnabled } from "@/lib/env";
import { requirePage } from "@/server/auth";
import { dashboardData } from "@/server/queries/dashboard";
import { Badge, Empty, Notice, Page, PageHeader, Panel, Stat, Tabs } from "@/components/ui";
import { BarList, ColumnChart } from "@/components/charts/columns";
import { HANDOFF_LABELS, type HandoffReason } from "@/domain/handoff/detector";
import { STAGE_LABEL, duration, formatMoney, microsToMoney, percent, relTime } from "@/lib/format";
import { STAGES } from "@/domain/crm/classifier";

export const metadata = { title: "Inicio" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ d?: string; denied?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const days = [7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 30;
  const { k, frt, daily, stages, topProducts, handoffReasons, attention, health } = await dashboardData(ctx.orgId, days, ctx.org.timezone);
  const cur = ctx.org.currency;
  const sales = salesEnabled();
  const aiPct = Number(health.ai_month_micros) / 1e4 / Math.max(1, health.ai_budget_cents);

  return (
    <>
      <PageHeader
        title="Inicio"
        description={`Actividad de los últimos ${days} días`}
      >
        <Tabs active={`/?d=${days}`} items={[7, 30, 90].map((d) => ({ href: `/?d=${d}`, label: `${d} días` }))} />
      </PageHeader>
      <Page className="grid gap-6">
        {sp.denied && <Notice tone="warn">No tienes permisos para acceder a esa sección.</Notice>}
        {health.wa_status !== "connected" && (
          <Notice tone="warn" title="WhatsApp no está conectado">
            El asistente no puede recibir ni enviar mensajes. <Link href="/settings/whatsapp" className="font-medium underline">Conectar número</Link>
          </Notice>
        )}
        {health.failed_24h > 0 && (
          <Notice tone="danger">
            {health.failed_24h} mensaje(s) no se pudieron entregar en las últimas 24 h. <Link href="/inbox?f=failed" className="font-medium underline">Revisar</Link>
          </Notice>
        )}
        {aiPct >= 0.8 && (
          <Notice tone={aiPct >= 1 ? "danger" : "warn"}>
            Consumo de IA del mes: {Math.round(aiPct * 100)} % del límite. {aiPct >= 1 ? "El asistente ha pasado las conversaciones a modo manual." : ""}{" "}
            <Link href="/settings/limits" className="font-medium underline">Ajustar límite</Link>
          </Notice>
        )}

        <Panel className="grid grid-cols-2 divide-line md:grid-cols-4 md:divide-x [&>*:nth-child(n+3)]:border-t [&>*:nth-child(n+3)]:border-line md:[&>*:nth-child(n+3)]:border-t-0">
          <Stat label="Conversaciones" value={k.conversations.toLocaleString("es-ES")} sub={`${k.new_customers} clientes nuevos`} />
          <Stat label="Atendidas sólo por la IA" value={percent(k.ai_resolved, k.conversations)} sub={`${k.handoffs} pasadas a persona`} />
          {sales ? (
            <>
              <Stat label="Pedidos" value={k.orders.toLocaleString("es-ES")} sub={`${k.orders_ai} creados por la IA · ${percent(k.orders, k.active_customers)} conversión`} />
              <Stat label="Ventas cobradas" value={formatMoney(Number(k.revenue_paid), cur)} sub={`${formatMoney(Number(k.revenue_orders), cur)} en pedidos`} />
            </>
          ) : (
            <>
              <Stat label="1.ª respuesta (mediana)" value={duration(frt.median_s)} sub={frt.unanswered ? `${frt.unanswered} sin responder` : "todas respondidas"} />
              <Stat label="Mensajes recibidos" value={k.msgs_in.toLocaleString("es-ES")} sub={`${k.msgs_ai} IA · ${k.msgs_human} equipo`} />
            </>
          )}
        </Panel>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel className="p-4">
            <h2 className="text-[13px] font-semibold">Conversaciones nuevas por día</h2>
            <div className="mt-4">
              <ColumnChart
                label="Conversaciones nuevas por día"
                data={daily.map((d) => ({ key: d.day, value: d.n, label: new Date(`${d.day}T12:00:00`).toLocaleDateString("es-ES", { day: "numeric", month: "short" }) }))}
              />
            </div>
          </Panel>
          <Panel className="grid grid-cols-2 content-start divide-line [&>*:nth-child(odd)]:border-r [&>*:nth-child(n+3)]:border-t [&>*]:border-line">
            {sales && <Stat label="1.ª respuesta (mediana)" value={duration(frt.median_s)} sub={frt.unanswered ? `${frt.unanswered} sin responder` : "todas respondidas"} />}
            {sales && <Stat label="Mensajes recibidos" value={k.msgs_in.toLocaleString("es-ES")} sub={`${k.msgs_ai} IA · ${k.msgs_human} equipo`} />}
            <Stat label="Coste de IA" value={microsToMoney(k.ai_cost_micros, "USD")} sub={k.conversations ? `${microsToMoney(Number(k.ai_cost_micros) / k.conversations, "USD")} por conversación` : "—"} />
            <Stat label="Coste de WhatsApp" value={microsToMoney(k.wa_cost_micros, k.wa_currency ?? "USD")} sub="estimado según tarifas configuradas" />
          </Panel>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <Panel className="p-4 lg:col-span-1">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[13px] font-semibold">Requieren atención</h2>
              <Link href="/inbox?f=human" className="text-[12px] text-ink-2 hover:text-ink">
                Ver todas
              </Link>
            </div>
            <ul className="mt-3 grid gap-px">
              {attention.length === 0 && <li className="py-2 text-[12.5px] text-ink-3">Nada pendiente. La IA está atendiendo.</li>}
              {attention.map((a) => (
                <li key={a.id}>
                  <Link href={`/inbox/${a.id}`} className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-subtle">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{a.customer}</span>
                      <span className="block truncate text-[12px] text-ink-2">{HANDOFF_LABELS[a.handoff_reason as HandoffReason] ?? a.handoff_reason}</span>
                    </span>
                    {a.priority === "urgent" && <Badge tone="danger">Urgente</Badge>}
                    <span className="text-[11.5px] text-ink-3">{relTime(a.handoff_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {sales && k.pending_discounts > 0 && (
              <Link href="/sales/discounts" className="mt-3 block text-[12.5px] text-warn hover:underline">
                {k.pending_discounts} petición(es) de descuento pendientes
              </Link>
            )}
          </Panel>
          {sales && <Panel className="p-4">
            <h2 className="text-[13px] font-semibold">Embudo de clientes</h2>
            <div className="mt-3">
              <BarList data={STAGES.map((s) => ({ label: STAGE_LABEL[s.id], value: stages.find((x) => x.stage === s.id)?.n ?? 0 }))} />
            </div>
          </Panel>}
          <Panel className={sales ? "p-4" : "p-4 lg:col-span-2"}>
            {sales && (
              <>
                <h2 className="text-[13px] font-semibold">Más vendidos</h2>
                <div className="mt-3">
                  {topProducts.length ? (
                    <BarList data={topProducts.map((p) => ({ label: p.name, value: p.units }))} format={(n) => `${n} ud.`} />
                  ) : (
                    <p className="text-[12.5px] text-ink-3">Aún no hay pedidos en este periodo.</p>
                  )}
                </div>
              </>
            )}
            {!sales && handoffReasons.length === 0 && (
              <>
                <h2 className="text-[13px] font-semibold">Motivos de traspaso a persona</h2>
                <p className="mt-3 text-[12.5px] text-ink-3">Ninguna conversación pasada a persona en este periodo.</p>
              </>
            )}
            {handoffReasons.length > 0 && (
              <>
                <h2 className={sales ? "mt-6 text-[13px] font-semibold" : "text-[13px] font-semibold"}>Motivos de traspaso a persona</h2>
                <div className="mt-3">
                  <BarList data={handoffReasons.map((h) => ({ label: HANDOFF_LABELS[h.reason as HandoffReason] ?? h.reason, value: h.n }))} />
                </div>
              </>
            )}
          </Panel>
        </div>
        {k.conversations === 0 && (
          <Empty title="Todavía no hay conversaciones">
            Cuando un cliente escriba a tu número de WhatsApp conectado, aparecerá en la <Link href="/inbox" className="underline">bandeja</Link>.
          </Empty>
        )}
      </Page>
    </>
  );
}
