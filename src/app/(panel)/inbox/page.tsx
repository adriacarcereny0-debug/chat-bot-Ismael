import { requirePage } from "@/server/auth";
import { InboxList, parseFilter } from "@/components/inbox/list";
import { LiveRefresh } from "@/components/panel/live";

export const metadata = { title: "Bandeja" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ f?: string; q?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  return (
    <div className="flex h-[calc(100dvh-3rem)] md:h-dvh">
      <LiveRefresh orgId={ctx.orgId} tables={["conversations"]} />
      <div className="w-full border-r border-line bg-surface md:w-[340px]">
        <InboxList orgId={ctx.orgId} userId={ctx.user.id} filter={parseFilter(sp.f)} q={sp.q ?? ""} tz={ctx.org.timezone} />
      </div>
      <div className="hidden flex-1 place-items-center text-[13px] text-ink-3 md:grid">Selecciona una conversación</div>
    </div>
  );
}
