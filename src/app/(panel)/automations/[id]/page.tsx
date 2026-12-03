import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Page, PageHeader, LinkButton } from "@/components/ui";
import { ActionForm, ConfirmSubmit } from "@/components/ui/client";
import { AutomationEditor, type AutomationDraft } from "@/components/automations/editor";
import { editorOptions } from "@/server/queries/automations";
import { automationOp } from "@/server/actions/automations";

export const metadata = { title: "Automatización" };

export default async function AutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("manager");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [a] = await db()`select * from automations where id = ${id} and org_id = ${ctx.orgId}`;
  if (!a) notFound();
  const opts = await editorOptions(ctx.orgId);
  const draft: AutomationDraft = {
    id: a.id, name: a.name, description: a.description, enabled: a.enabled, trigger: a.trigger, conditions: a.conditions, actions: a.actions,
    quiet_hours: a.quiet_hours, max_runs_per_customer: a.max_runs_per_customer, cooldown_hours: a.cooldown_hours, requires_marketing_consent: a.requires_marketing_consent,
  };
  return (
    <>
      <PageHeader
        title={a.name}
        actions={<>
          <ActionForm action={automationOp}><input type="hidden" name="op" value="delete" /><input type="hidden" name="id" value={a.id} /><ConfirmSubmit variant="ghost" size="md" message="¿Eliminar esta automatización y su historial?">Eliminar</ConfirmSubmit></ActionForm>
          <LinkButton href="/automations" variant="ghost">Volver</LinkButton>
        </>}
      />
      <Page><AutomationEditor key={a.updated_at.toISOString?.() ?? String(a.updated_at)} initial={draft} {...opts} /></Page>
    </>
  );
}
