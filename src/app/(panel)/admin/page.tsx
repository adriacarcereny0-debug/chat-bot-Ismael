import { db } from "@/lib/db";
import { requirePlatformAdmin } from "@/server/auth";
import { Badge, Input, Page, PageHeader, Panel, Select, Stat, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { setOrgStatus, setPlatformAi, setWaRates } from "@/server/actions/platform";
import { platformAiEnabled } from "@/server/send-gate";
import { QUEUES, queue } from "@/queue/queues";
import { redisEnabled } from "@/lib/env";
import { microsToMoney, relTime } from "@/lib/format";

export const metadata = { title: "Plataforma" };
export const dynamic = "force-dynamic";

/** Sin Redis la "cola" es la propia base de datos: trabajo pendiente según su estado. */
async function pendingWork() {
  const [r] = await db()`select
      (select count(*)::int from webhook_events where processed_at is null and received_at > now() - interval '2 days') as webhooks,
      (select count(*)::int from messages where direction = 'in' and processed_at is null and created_at > now() - interval '2 days') as inbound,
      (select count(*)::int from messages where direction = 'out' and status = 'queued') as outbound,
      (select count(*)::int from messages where direction = 'out' and status = 'failed' and created_at > now() - interval '1 day') as failed`;
  return r as { webhooks: number; inbound: number; outbound: number; failed: number };
}

async function queueStats() {
  try {
    return await Promise.all(
      Object.values(QUEUES).map(async (n) => {
        const c = (await (await queue(n)).getJobCounts("waiting", "active", "delayed", "failed")) as Record<string, number>;
        return { name: n, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 };
      }),
    );
  } catch {
    return null;
  }
}

export default async function AdminPage() {
  await requirePlatformAdmin();
  const sql = db();
  const orgs = await sql`select o.id, o.name, o.slug, o.status, o.created_at, o.wa_rates,
      (select count(*)::int from memberships m where m.org_id = o.id and m.active) as members,
      (select count(*)::int from messages ms where ms.org_id = o.id and ms.created_at > now() - interval '30 days') as messages30,
      (select coalesce(sum(cost_micros), 0)::bigint from usage_events u where u.org_id = o.id and u.kind <> 'whatsapp' and u.created_at > now() - interval '30 days') as ai30,
      (select string_agg(w.status, ',') from whatsapp_accounts w where w.org_id = o.id) as wa
    from organizations o order by o.created_at desc limit 500`;
  const [h] = await sql`select
      (select count(*)::int from webhook_events where processed_at is null and received_at < now() - interval '2 minutes') as webhook_backlog,
      (select count(*)::int from messages where direction = 'out' and status = 'failed' and created_at > now() - interval '24 hours') as failed24,
      (select count(*)::int from conversations where ai_status = 'thinking' and updated_at < now() - interval '5 minutes') as stuck,
      (select coalesce(sum(cost_micros), 0)::bigint from usage_events where kind <> 'whatsapp' and created_at > now() - interval '30 days') as ai30`;
  const inline = !redisEnabled();
  const [queues, pending] = await Promise.all([inline ? null : queueStats(), inline ? pendingWork() : null]);
  const platformAi = await platformAiEnabled();
  return (
    <>
      <PageHeader title="Plataforma" description="Superadministración: empresas, salud del sistema y tarifas. Las acciones quedan registradas en la auditoría de cada empresa." />
      <Page className="grid gap-8">
        <Panel className="grid grid-cols-2 md:grid-cols-4 md:divide-x md:divide-line">
          <Stat label="Empresas" value={orgs.length} sub={`${orgs.filter((o) => o.status === "active").length} activas`} />
          <Stat label="Coste IA 30 días" value={microsToMoney(Number(h.ai30), "USD")} />
          <Stat label="Envíos fallidos 24 h" value={h.failed24} tone={h.failed24 > 0 ? "warn" : undefined} />
          <Stat label="Webhooks atascados" value={h.webhook_backlog + h.stuck} tone={h.webhook_backlog + h.stuck > 0 ? "danger" : undefined} sub="el barrido los recupera cada minuto" />
        </Panel>
        <section className="grid gap-2">
          <h2 className="text-[13.5px] font-semibold">Parada global de IA</h2>
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            {platformAi ? <Badge tone="accent">IA activa en la plataforma</Badge> : <Badge tone="danger">Parada global activa</Badge>}
            <ActionForm action={setPlatformAi}>
              <input type="hidden" name="enabled" value={platformAi ? "false" : "true"} />
              {platformAi
                ? <ConfirmSubmit message="¿Detener la IA y los envíos automáticos de TODAS las empresas?">Detener la IA en todas las empresas</ConfirmSubmit>
                : <SubmitButton>Reactivar la IA en la plataforma</SubmitButton>}
            </ActionForm>
          </div>
        </section>
        <section className="grid gap-2">
          <h2 className="text-[13.5px] font-semibold">Colas</h2>
          {pending ? (
            <>
              <p className="text-[12.5px] text-ink-3">Sin Redis: los mensajes se procesan dentro de Vercel y lo pendiente se recupera automáticamente cada minuto con actividad (y una vez al día como mínimo).</p>
              <Table>
                <thead><tr><Th>Pendiente</Th><Th className="text-right">Cantidad</Th></tr></thead>
                <tbody>
                  <tr><Td>Avisos de Meta sin procesar</Td><Td className="text-right tabular">{pending.webhooks}</Td></tr>
                  <tr><Td>Mensajes de clientes sin responder</Td><Td className="text-right tabular">{pending.inbound}</Td></tr>
                  <tr><Td>Mensajes en cola de envío</Td><Td className="text-right tabular">{pending.outbound}</Td></tr>
                  <tr><Td>Envíos fallidos (24 h)</Td><Td className={`text-right tabular ${pending.failed ? "text-danger" : ""}`}>{pending.failed}</Td></tr>
                </tbody>
              </Table>
            </>
          ) : queues ? (
            <Table>
              <thead><tr><Th>Cola</Th><Th className="text-right">En espera</Th><Th className="text-right">Activas</Th><Th className="text-right">Programadas</Th><Th className="text-right">Fallidas</Th></tr></thead>
              <tbody>{queues.map((q) => <tr key={q.name}><Td className="font-mono text-[12.5px]">{q.name}</Td><Td className="text-right tabular">{q.waiting}</Td><Td className="text-right tabular">{q.active}</Td><Td className="text-right tabular">{q.delayed}</Td><Td className={`text-right tabular ${q.failed ? "text-danger" : ""}`}>{q.failed}</Td></tr>)}</tbody>
            </Table>
          ) : <p className="text-[13px] text-danger">No se pudo conectar con Redis.</p>}
        </section>
        <section className="grid gap-2">
          <h2 className="text-[13.5px] font-semibold">Empresas</h2>
          <Table>
            <thead><tr><Th>Empresa</Th><Th className="text-right">Usuarios</Th><Th className="text-right">Mensajes 30 d</Th><Th className="text-right">IA 30 d</Th><Th>WhatsApp</Th><Th>Tarifas WhatsApp (por mensaje)</Th><Th>Estado</Th></tr></thead>
            <tbody>
              {orgs.map((o) => {
                const r = o.wa_rates as Record<string, string | number>;
                return (
                  <tr key={o.id}>
                    <Td><p className="font-medium">{o.name}</p><p className="text-[12px] text-ink-3">{o.slug} · {relTime(o.created_at)}</p></Td>
                    <Td className="text-right tabular">{o.members}</Td>
                    <Td className="text-right tabular">{o.messages30.toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{microsToMoney(Number(o.ai30), "USD")}</Td>
                    <Td className="text-[12.5px] text-ink-2">{o.wa ?? "—"}</Td>
                    <Td>
                      <ActionForm action={setWaRates} className="flex items-center gap-1">
                        <input type="hidden" name="org_id" value={o.id} />
                        <Select name="currency" defaultValue={String(r.currency)} className="w-18" aria-label="Moneda"><option>USD</option><option>EUR</option></Select>
                        <Input name="marketing" defaultValue={String(r.marketing)} className="w-16" aria-label="Marketing" title="Marketing" />
                        <Input name="utility" defaultValue={String(r.utility)} className="w-16" aria-label="Utilidad" title="Utilidad" />
                        <Input name="authentication" defaultValue={String(r.authentication)} className="w-16" aria-label="Autenticación" title="Autenticación" />
                        <SubmitButton variant="ghost" size="sm" pendingText="…">OK</SubmitButton>
                      </ActionForm>
                    </Td>
                    <Td>
                      <ActionForm action={setOrgStatus} className="flex items-center gap-2">
                        <input type="hidden" name="org_id" value={o.id} />
                        <input type="hidden" name="status" value={o.status === "active" ? "suspended" : "active"} />
                        <Badge tone={o.status === "active" ? "accent" : "danger"}>{o.status === "active" ? "Activa" : o.status === "suspended" ? "Suspendida" : "Cancelada"}</Badge>
                        {o.status !== "cancelled" && (o.status === "active" ? <ConfirmSubmit variant="ghost" message={`¿Suspender ${o.name}? La IA dejará de responder.`}>Suspender</ConfirmSubmit> : <SubmitButton variant="ghost" size="sm">Reactivar</SubmitButton>)}
                      </ActionForm>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <p className="text-[12px] text-ink-3">Tarifas: marketing · utilidad · autenticación. Verifica los importes con la tabla oficial de precios de WhatsApp Business de Meta para el país de cada empresa.</p>
        </section>
      </Page>
    </>
  );
}
