import Link from "next/link";
import { Search } from "lucide-react";
import clsx from "clsx";
import { listConversations, inboxCounts, type InboxFilter } from "@/server/queries/inbox";
import { shortTime } from "@/lib/format";

const FILTERS: { id: InboxFilter; label: string }[] = [
  { id: "all", label: "Abiertas" },
  { id: "human", label: "Para persona" },
  { id: "mine", label: "Mías" },
  { id: "ai", label: "IA" },
  { id: "unassigned", label: "Sin asignar" },
  { id: "failed", label: "Con errores" },
  { id: "closed", label: "Cerradas" },
];

export function parseFilter(f?: string): InboxFilter {
  return (FILTERS.some((x) => x.id === f) ? f : "all") as InboxFilter;
}

const MODE_DOT: Record<string, string> = { auto: "bg-accent", copilot: "bg-info", manual: "bg-ink-3" };

export async function InboxList({ orgId, userId, filter, q, activeId, tz }: { orgId: string; userId: string; filter: InboxFilter; q: string; activeId?: string; tz: string }) {
  const [rows, counts] = await Promise.all([listConversations(orgId, userId, filter, q), inboxCounts(orgId, userId)]);
  const qs = (f: InboxFilter) => `?f=${f}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  const countFor: Partial<Record<InboxFilter, number>> = { all: counts.all, human: counts.human, mine: counts.mine };
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line p-3">
        <form className="relative" action="/inbox">
          <input type="hidden" name="f" value={filter} />
          <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-ink-3" />
          <input
            name="q"
            defaultValue={q}
            placeholder="Buscar cliente, teléfono o texto"
            className="h-8 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-[13px] placeholder:text-ink-3 focus:border-ink/40 focus:outline-none"
          />
        </form>
        <div className="mt-2.5 flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Link
              key={f.id}
              href={`/inbox${qs(f.id)}`}
              className={clsx("h-6 rounded-[5px] px-2 text-[12px] leading-6", filter === f.id ? "bg-ink text-white" : "text-ink-2 hover:bg-subtle")}
            >
              {f.label}
              {countFor[f.id] ? <span className="ml-1 opacity-70 tabular">{countFor[f.id]}</span> : null}
            </Link>
          ))}
        </div>
      </div>
      <ul className="flex-1 overflow-y-auto">
        {rows.length === 0 && <li className="p-4 text-[12.5px] text-ink-3">{q ? "Sin resultados." : "No hay conversaciones en esta vista."}</li>}
        {rows.map((c) => (
          <li key={c.id}>
            <Link
              href={`/inbox/${c.id}${qs(filter)}`}
              className={clsx("flex gap-2.5 border-b border-line px-3 py-2.5", activeId === c.id ? "bg-subtle" : "hover:bg-subtle/60")}
              aria-current={activeId === c.id ? "page" : undefined}
            >
              <span className={clsx("mt-1.5 size-1.5 shrink-0 rounded-full", MODE_DOT[c.mode])} title={`Modo ${c.mode}`} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className={clsx("flex-1 truncate text-[13px]", c.unread_count > 0 ? "font-semibold" : "font-medium")}>{c.customer}</span>
                  <span className="shrink-0 text-[11px] text-ink-3 tabular">{c.last_message_at ? shortTime(c.last_message_at, tz) : ""}</span>
                </span>
                <span className="mt-0.5 flex items-center gap-1.5">
                  <span className={clsx("flex-1 truncate text-[12.5px]", c.unread_count > 0 ? "text-ink" : "text-ink-2")}>
                    {c.ai_status === "thinking" ? <em className="text-accent not-italic">La IA está escribiendo…</em> : (c.last_message_preview ?? "")}
                  </span>
                  {c.priority === "urgent" && <span className="rounded bg-danger px-1 text-[10.5px] font-medium text-white">Urgente</span>}
                  {c.priority === "high" && c.handoff_reason && <span className="rounded bg-warn-soft px-1 text-[10.5px] font-medium text-warn">Persona</span>}
                  {c.unread_count > 0 && <span className="min-w-4 rounded-full bg-accent px-1 text-center text-[10.5px] font-medium text-white tabular">{c.unread_count}</span>}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
