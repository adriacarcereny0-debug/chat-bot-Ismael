import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Badge, Checkbox, Empty, Page, PageHeader, Tabs, cx } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { LiveRefresh } from "@/components/panel/live";
import { markNotifications, setNotifyPreference } from "@/server/actions/notifications";
import { relTime } from "@/lib/format";

export const metadata = { title: "Avisos" };

const PRIORITY: Record<string, { label: string; tone: "danger" | "warn" | "neutral" }> = { urgent: { label: "Urgente", tone: "danger" }, high: { label: "Alta", tone: "warn" }, normal: { label: "", tone: "neutral" }, low: { label: "", tone: "neutral" } };

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const sql = db();
  const items = await sql`select * from notifications where org_id = ${ctx.orgId} and (user_id is null or user_id = ${ctx.user.id})
    ${sp.all ? sql`` : sql`and read_at is null`} order by (read_at is null) desc, case priority when 'urgent' then 0 when 'high' then 1 else 2 end, created_at desc limit 200`;
  const [m] = await sql`select notify_handoffs from memberships where org_id = ${ctx.orgId} and user_id = ${ctx.user.id}`;
  return (
    <>
      <LiveRefresh orgId={ctx.orgId} tables={["notifications"]} pollMs={20000} />
      <PageHeader
        title="Avisos"
        description="Traspasos a una persona, pagos, errores de envío y avisos del sistema."
        actions={<ActionForm action={markNotifications}><SubmitButton variant="secondary" size="sm" pendingText="…">Marcar todo como leído</SubmitButton></ActionForm>}
      >
        <Tabs active={sp.all ? "/notifications?all=1" : "/notifications"} items={[{ href: "/notifications", label: "Sin leer" }, { href: "/notifications?all=1", label: "Todos" }]} />
      </PageHeader>
      <Page className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        {items.length === 0 ? (
          <Empty title="Nada pendiente">Te avisaremos aquí cuando un cliente necesite a una persona.</Empty>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
            {items.map((n) => (
              <li key={n.id} className={cx("flex items-start gap-3 px-4 py-3", n.read_at && "opacity-60")}>
                <span className={cx("mt-1.5 size-1.5 shrink-0 rounded-full", n.read_at ? "bg-transparent" : n.priority === "urgent" ? "bg-danger" : n.priority === "high" ? "bg-warn" : "bg-accent")} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium">
                    {n.link ? <Link href={n.link} className="hover:underline">{n.title}</Link> : n.title}
                    {PRIORITY[n.priority]?.label && <Badge tone={PRIORITY[n.priority].tone} className="ml-2">{PRIORITY[n.priority].label}</Badge>}
                  </p>
                  {n.body && <p className="text-[13px] text-ink-2">{n.body}</p>}
                  <p className="mt-0.5 text-[12px] text-ink-3">{relTime(n.created_at)}</p>
                </div>
                {!n.read_at && <ActionForm action={markNotifications}><input type="hidden" name="id" value={n.id} /><SubmitButton variant="ghost" size="sm" pendingText="…">Leído</SubmitButton></ActionForm>}
              </li>
            ))}
          </ul>
        )}
        <aside>
          <ActionForm action={setNotifyPreference} className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Mis alertas</h2>
            <Checkbox name="notify_handoffs" defaultChecked={m?.notify_handoffs ?? true} label="Alertas de escritorio para traspasos y avisos urgentes" hint="Requiere permitir notificaciones en el navegador." />
            <div><SubmitButton variant="secondary" size="sm">Guardar</SubmitButton></div>
          </ActionForm>
        </aside>
      </Page>
    </>
  );
}
