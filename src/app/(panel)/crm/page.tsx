import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Notice, Page, PageHeader, Input, LinkButton } from "@/components/ui";
import { Kanban, type Card } from "@/components/crm/kanban";
import { LiveRefresh } from "@/components/panel/live";
import { STAGES } from "@/domain/crm/classifier";
import { formatMoney, relTime } from "@/lib/format";

export const metadata = { title: "Clientes" };

export default async function CrmPage({ searchParams }: { searchParams: Promise<{ q?: string; erased?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const sql = db();
  const rows = await sql`
    select * from (
      select cu.id, coalesce(cu.name, cu.profile_name, '+' || cu.wa_id) as name, cu.stage, cu.intent_score, cu.stage_locked, cu.last_contact_at,
        (select c.id from conversations c where c.customer_id = cu.id order by c.last_message_at desc nulls last limit 1) as conversation_id,
        exists (select 1 from conversations c where c.customer_id = cu.id and c.mode = 'manual' and c.handoff_reason is not null and c.status <> 'closed') as handoff,
        coalesce((select o.total_cents from orders o where o.customer_id = cu.id and o.status not in ('cancelled','returned') order by o.created_at desc limit 1),
                 (select q.total_cents from quotes q where q.customer_id = cu.id and q.status in ('sent','draft','pending_approval') order by q.created_at desc limit 1)) as value_cents,
        row_number() over (partition by cu.stage order by cu.last_contact_at desc nulls last) as rn
      from customers cu
      where cu.org_id = ${ctx.orgId} and cu.erased_at is null and not cu.is_sandbox
        ${q ? sql`and (cu.name ilike ${like} or cu.profile_name ilike ${like} or cu.wa_id like ${like} or cu.email ilike ${like} or ${q.toLowerCase()} = any(cu.tags))` : sql``}
    ) x where rn <= 60`;
  const cards: Card[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    stage: r.stage,
    intent: r.intent_score,
    locked: r.stage_locked,
    lastContact: r.last_contact_at ? relTime(r.last_contact_at) : null,
    value: r.value_cents ? formatMoney(r.value_cents, ctx.org.currency) : null,
    conversationId: r.conversation_id,
    handoff: r.handoff,
  }));
  return (
    <>
      <PageHeader
        title="Clientes"
        description="Embudo comercial. La IA clasifica automáticamente; si mueves un cliente, su etapa queda fijada."
        actions={
          <form className="flex gap-2">
            <Input name="q" defaultValue={q} placeholder="Nombre, teléfono, email o etiqueta" className="w-64" />
            {q && (
              <LinkButton href="/crm" variant="ghost">
                Limpiar
              </LinkButton>
            )}
          </form>
        }
      />
      <Page>
        <LiveRefresh orgId={ctx.orgId} tables={["customers"]} pollMs={20000} />
        {sp.erased && <div className="mb-4"><Notice tone="accent">Los datos personales del cliente se han eliminado.</Notice></div>}
        <Kanban columns={STAGES} cards={cards} canEdit={can(ctx, "agent")} />
        <p className="text-[12px] text-ink-3">Se muestran hasta 60 clientes por columna, ordenados por último contacto. Usa la búsqueda para encontrar el resto.</p>
      </Page>
    </>
  );
}
