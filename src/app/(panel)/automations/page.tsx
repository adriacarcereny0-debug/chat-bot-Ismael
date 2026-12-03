import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Empty, LinkButton, Page, PageHeader, Table, Td, Th } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { automationOp } from "@/server/actions/automations";
import { TRIGGER_LABELS, type TriggerEvent } from "@/domain/automations/engine";
import { relTime } from "@/lib/format";

export const metadata = { title: "Automatizaciones" };

const RUN_STATUS: Record<string, string> = { scheduled: "Programada", done: "Ejecutada", skipped: "Omitida", failed: "Error", cancelled: "Cancelada" };

export default async function AutomationsPage() {
  const ctx = await requirePage("viewer");
  const sql = db();
  const autos = await sql`select a.*,
      (select count(*)::int from automation_runs r where r.automation_id = a.id and r.status = 'done' and r.executed_at > now() - interval '30 days') as done30,
      (select count(*)::int from automation_runs r where r.automation_id = a.id and r.status = 'scheduled') as pending
    from automations a where a.org_id = ${ctx.orgId} order by a.created_at`;
  const runs = await sql`select r.*, a.name as automation, coalesce(c.name, c.profile_name, '+' || c.wa_id) as customer from automation_runs r
    join automations a on a.id = r.automation_id join customers c on c.id = r.customer_id
    where r.org_id = ${ctx.orgId} order by coalesce(r.executed_at, r.scheduled_for) desc limit 30`;
  const editable = can(ctx, "manager");
  return (
    <>
      <PageHeader
        title="Automatizaciones"
        description="Seguimientos automáticos que respetan la ventana de 24 h, las plantillas aprobadas, las bajas y el consentimiento comercial."
        actions={editable && (
          <>
            <ActionForm action={automationOp}><input type="hidden" name="op" value="install_defaults" /><SubmitButton variant="ghost" size="md" pendingText="Añadiendo…">Añadir recomendadas</SubmitButton></ActionForm>
            <LinkButton href="/automations/new" variant="primary">Nueva automatización</LinkButton>
          </>
        )}
      />
      <Page className="grid gap-8">
        {autos.length === 0 ? (
          <Empty title="Sin automatizaciones">Empieza con las recomendadas: recuperar clientes que no responden, presupuestos y pagos pendientes, avisos de reposición y posventa. Se añaden desactivadas.</Empty>
        ) : (
          <Table>
            <thead><tr><Th>Automatización</Th><Th>Disparador</Th><Th className="text-right">Enviadas 30 d</Th><Th className="text-right">En cola</Th><Th>Estado</Th></tr></thead>
            <tbody>
              {autos.map((a) => (
                <tr key={a.id} className="hover:bg-subtle/50">
                  <Td><Link href={`/automations/${a.id}`} className="font-medium hover:underline">{a.name}</Link>{a.description && <p className="text-[12px] text-ink-3">{a.description}</p>}</Td>
                  <Td className="text-ink-2">{TRIGGER_LABELS[(a.trigger as { event: TriggerEvent }).event]} · {(a.trigger as { delay_hours: number }).delay_hours} h</Td>
                  <Td className="text-right tabular">{a.done30}</Td>
                  <Td className="text-right tabular">{a.pending}</Td>
                  <Td>
                    {editable ? (
                      <ActionForm action={automationOp} className="flex items-center gap-2">
                        <input type="hidden" name="op" value="toggle" /><input type="hidden" name="id" value={a.id} />
                        {a.enabled ? <Badge tone="accent">Activa</Badge> : <Badge>Inactiva</Badge>}
                        <SubmitButton variant="ghost" size="sm" pendingText="…">{a.enabled ? "Desactivar" : "Activar"}</SubmitButton>
                      </ActionForm>
                    ) : a.enabled ? <Badge tone="accent">Activa</Badge> : <Badge>Inactiva</Badge>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {runs.length > 0 && (
          <section className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Actividad reciente</h2>
            <Table>
              <thead><tr><Th>Cliente</Th><Th>Automatización</Th><Th>Estado</Th><Th>Detalle</Th><Th>Cuándo</Th><Th className="w-0" /></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <Td>{r.conversation_id ? <Link href={`/inbox/${r.conversation_id}`} className="hover:underline">{r.customer}</Link> : r.customer}</Td>
                    <Td className="text-ink-2">{r.automation}</Td>
                    <Td><Badge tone={r.status === "done" ? "accent" : r.status === "failed" ? "danger" : r.status === "scheduled" ? "info" : "neutral"}>{RUN_STATUS[r.status]}</Badge></Td>
                    <Td className="max-w-xs truncate text-[12.5px] text-ink-2">{r.result ?? "—"}</Td>
                    <Td className="text-[12.5px] text-ink-2">{relTime(r.executed_at ?? r.scheduled_for)}</Td>
                    <Td>{editable && r.status === "scheduled" && <ActionForm action={automationOp}><input type="hidden" name="op" value="cancel_run" /><input type="hidden" name="id" value={r.id} /><SubmitButton variant="ghost" size="sm">Cancelar</SubmitButton></ActionForm>}</Td>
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
