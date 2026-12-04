import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Field, Input, LinkButton, Page, PageHeader, Section, Select, Table, Td, Th, Textarea, buttonClass } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { addCustomerNote, updateCustomer } from "@/server/actions/inbox";
import { eraseCustomer, setConsent, unlockStage } from "@/server/actions/crm";
import { STAGES } from "@/domain/crm/classifier";
import { STAGE_LABEL, dateTime, formatMoney, relTime } from "@/lib/format";
import { salesEnabled } from "@/lib/env";

export const metadata = { title: "Cliente" };

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sql = db();
  const [c] = await sql`select * from customers where id = ${id} and org_id = ${ctx.orgId}`;
  if (!c) notFound();
  const [conversations, orders, quotes, notes, consents, alerts] = await Promise.all([
    sql`select id, mode, status, last_message_at, last_message_preview from conversations where customer_id = ${id} order by last_message_at desc nulls last`,
    sql`select id, number, status, total_cents, created_at from orders where customer_id = ${id} order by created_at desc`,
    sql`select id, number, status, total_cents, created_at from quotes where customer_id = ${id} order by created_at desc limit 20`,
    sql`select n.*, coalesce(p.full_name, p.email) as author from customer_notes n left join profiles p on p.user_id = n.author_id where customer_id = ${id} order by created_at desc`,
    sql`select * from consents where customer_id = ${id} order by created_at desc limit 20`,
    sql`select s.created_at, p.name from stock_alerts s join products p on p.id = s.product_id where s.customer_id = ${id} and s.notified_at is null`,
  ]);
  const cur = ctx.org.currency;
  const name = c.name ?? c.profile_name ?? `+${c.wa_id}`;
  const agent = can(ctx, "agent");
  const admin = can(ctx, "admin");
  if (c.erased_at) {
    return (
      <>
        <PageHeader title="Cliente eliminado" description={`Datos personales eliminados el ${dateTime(c.erased_at, ctx.org.timezone)} por solicitud RGPD.`} />
        <Page>Se conservan sólo los pedidos y facturas exigidos por la normativa fiscal.</Page>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title={name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            +{c.wa_id} · {STAGE_LABEL[c.stage]} · intención {c.intent_score}/100
            {c.opted_out_at && <Badge tone="danger">Baja de comunicaciones</Badge>}
          </span>
        }
        actions={conversations[0] && <LinkButton href={`/inbox/${conversations[0].id}`} variant="primary">Abrir conversación</LinkButton>}
      />
      <Page className="max-w-5xl">
        <Section title="Datos" description="La etapa se calcula sola salvo que la fijes manualmente.">
          <ActionForm action={updateCustomer} className="grid max-w-lg gap-3">
            <input type="hidden" name="customer_id" value={c.id} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Nombre"><Input name="name" defaultValue={c.name ?? ""} placeholder={c.profile_name ?? ""} disabled={!agent} /></Field>
              <Field label="Email"><Input name="email" type="email" defaultValue={c.email ?? ""} disabled={!agent} /></Field>
              <Field label="Etapa">
                <Select name="stage" defaultValue={c.stage} disabled={!agent}>
                  {STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </Select>
              </Field>
              <Field label="Etiquetas"><Input name="tags" defaultValue={(c.tags as string[]).join(", ")} disabled={!agent} /></Field>
            </div>
            {agent && <div><SubmitButton>Guardar</SubmitButton></div>}
          </ActionForm>
          {c.stage_locked && agent && (
            <ActionForm action={unlockStage} className="mt-3">
              <input type="hidden" name="customer_id" value={c.id} />
              <p className="text-[12.5px] text-ink-2">La etapa está fijada manualmente. <SubmitButton variant="ghost" size="sm">Volver a automático</SubmitButton></p>
            </ActionForm>
          )}
          {(c.interests as { name: string; at: string }[]).length > 0 && (
            <p className="mt-4 text-[12.5px] text-ink-2">Intereses: {(c.interests as { name: string }[]).map((i) => i.name).join(", ")}</p>
          )}
          {alerts.length > 0 && <p className="mt-1 text-[12.5px] text-ink-2">Espera reposición de: {alerts.map((a) => a.name).join(", ")}</p>}
        </Section>

        {salesEnabled() && <Section title="Pedidos y presupuestos">
          {orders.length + quotes.length === 0 ? (
            <p className="text-[13px] text-ink-3">Sin pedidos ni presupuestos.</p>
          ) : (
            <Table>
              <thead><tr><Th>Número</Th><Th>Estado</Th><Th className="text-right">Total</Th><Th>Fecha</Th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}><Td><Link className="font-medium hover:underline" href={`/sales/orders/${o.id}`}>{o.number}</Link></Td><Td>{o.status}</Td><Td className="text-right tabular">{formatMoney(o.total_cents, cur)}</Td><Td>{relTime(o.created_at)}</Td></tr>
                ))}
                {quotes.map((q) => (
                  <tr key={q.id}><Td><Link className="hover:underline" href={`/sales/quotes/${q.id}`}>{q.number}</Link></Td><Td>Presupuesto · {q.status}</Td><Td className="text-right tabular">{formatMoney(q.total_cents, cur)}</Td><Td>{relTime(q.created_at)}</Td></tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>}

        <Section title="Notas internas">
          {agent && (
            <ActionForm action={addCustomerNote} resetOnSuccess className="grid max-w-lg gap-2">
              <input type="hidden" name="customer_id" value={c.id} />
              <Textarea name="body" rows={2} placeholder="Sólo visible para el equipo" />
              <div><SubmitButton variant="secondary" size="sm">Añadir nota</SubmitButton></div>
            </ActionForm>
          )}
          <ul className="mt-3 grid max-w-lg gap-2">
            {notes.map((n) => (
              <li key={n.id} className="rounded-md bg-subtle px-3 py-2 text-[13px]">
                <p className="whitespace-pre-wrap">{n.body}</p>
                <p className="mt-1 text-[11.5px] text-ink-3">{n.author ?? "Equipo"} · {dateTime(n.created_at, ctx.org.timezone)}</p>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Comunicaciones comerciales" description="Los seguimientos automáticos sólo se envían a quien no se ha dado de baja; los comerciales requieren consentimiento.">
          <p className="text-[13px]">
            Estado: {c.opted_out_at ? <Badge tone="danger">Baja desde {dateTime(c.opted_out_at, ctx.org.timezone)}</Badge> : c.marketing_opt_in ? <Badge tone="accent">Acepta comunicaciones</Badge> : <Badge>Sin consentimiento</Badge>}
          </p>
          {agent && (
            <ActionForm action={setConsent} className="mt-3 grid max-w-lg gap-2">
              <input type="hidden" name="customer_id" value={c.id} />
              {!c.marketing_opt_in && <Input name="evidence" placeholder="Cómo se obtuvo el consentimiento" />}
              <div className="flex gap-2">
                {c.marketing_opt_in ? (
                  <SubmitButton variant="secondary" size="sm" name="granted" value="false">Registrar baja</SubmitButton>
                ) : (
                  <SubmitButton variant="secondary" size="sm" name="granted" value="true">Registrar consentimiento</SubmitButton>
                )}
              </div>
            </ActionForm>
          )}
          {consents.length > 0 && (
            <ul className="mt-3 grid gap-1 text-[12px] text-ink-2">
              {consents.map((k) => (
                <li key={k.id}>{dateTime(k.created_at, ctx.org.timezone)} · {k.kind} · {k.granted ? "concedido" : "retirado"} · {k.source}{k.evidence ? ` · «${k.evidence}»` : ""}</li>
              ))}
            </ul>
          )}
        </Section>

        {admin && (
          <Section title="Protección de datos" description="Derechos de acceso, portabilidad y supresión (RGPD). Los pedidos y facturas se conservan por obligación legal.">
            <a href={`/api/customers/${c.id}/export`} className={buttonClass("secondary")}>Exportar datos (JSON)</a>
            <ActionForm action={eraseCustomer} className="mt-5 grid max-w-sm gap-2">
              <input type="hidden" name="customer_id" value={c.id} />
              <Field label="Eliminar datos personales" hint="Anonimiza mensajes, notas, direcciones y archivos. No se puede deshacer. Escribe BORRAR.">
                <Input name="confirm" autoComplete="off" />
              </Field>
              <div><SubmitButton variant="danger">Eliminar definitivamente</SubmitButton></div>
            </ActionForm>
          </Section>
        )}
      </Page>
    </>
  );
}
