import { requirePage } from "@/server/auth";
import { Page, PageHeader, LinkButton } from "@/components/ui";
import { AutomationEditor } from "@/components/automations/editor";
import { editorOptions } from "@/server/queries/automations";

export const metadata = { title: "Nueva automatización" };

export default async function NewAutomationPage() {
  const ctx = await requirePage("manager");
  const opts = await editorOptions(ctx.orgId);
  return (
    <>
      <PageHeader title="Nueva automatización" actions={<LinkButton href="/automations" variant="ghost">Volver</LinkButton>} />
      <Page>
        <AutomationEditor
          {...opts}
          initial={{ name: "", description: "", enabled: false, trigger: { event: "no_reply", delay_hours: 24 }, conditions: [], actions: [{ type: "send_message", text: "" }], quiet_hours: { start: "21:00", end: "09:30" }, max_runs_per_customer: 1, cooldown_hours: 72, requires_marketing_consent: false }}
        />
      </Page>
    </>
  );
}
