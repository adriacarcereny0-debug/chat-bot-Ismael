import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { conversationDetail } from "@/server/queries/inbox";
import { InboxList, parseFilter } from "@/components/inbox/list";
import { MessageList } from "@/components/inbox/messages";
import { Composer } from "@/components/inbox/composer";
import { AssignSelect, ConversationOp, DraftCard, ModeSwitch, RetryAi } from "@/components/inbox/controls";
import { CustomerPanel } from "@/components/inbox/customer-panel";
import { AutoScroll } from "@/components/inbox/autoscroll";
import { LiveRefresh } from "@/components/panel/live";
import { Badge } from "@/components/ui";
import { HANDOFF_LABELS, type HandoffReason } from "@/domain/handoff/detector";
import { isWindowOpen, windowClosesAt } from "@/whatsapp/window";
import { STAGE_LABEL, relTime } from "@/lib/format";

export const metadata = { title: "Conversación" };

const REASON: Record<string, string> = { ...HANDOFF_LABELS, seller_intervened: "Un vendedor respondió desde la app del móvil" };

export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ f?: string; q?: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await conversationDetail(ctx.orgId, id);
  if (!d) notFound();
  if (d.conv.unread_count > 0) await db()`update conversations set unread_count = 0 where id = ${id}`;
  const c = d.conv;
  const canWrite = can(ctx, "agent");
  const windowOpen = isWindowOpen(c.last_inbound_at);
  const closes = windowClosesAt(c.last_inbound_at);
  const name = c.name ?? c.profile_name ?? `+${c.wa_id}`;
  const paused = c.ai_paused_until && new Date(c.ai_paused_until) > new Date();

  return (
    <div className="flex h-[calc(100dvh-3rem)] md:h-dvh">
      <LiveRefresh orgId={ctx.orgId} tables={["messages", "conversations", "ai_drafts"]} conversationId={id} />
      <div className="hidden w-[320px] shrink-0 border-r border-line bg-surface 2xl:block">
        <InboxList orgId={ctx.orgId} userId={ctx.user.id} filter={parseFilter(sp.f)} q={sp.q ?? ""} activeId={id} tz={ctx.org.timezone} />
      </div>
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2.5 md:px-4">
          <Link href={`/inbox?f=${sp.f ?? "all"}`} className="rounded p-1 hover:bg-subtle 2xl:hidden" aria-label="Volver a la bandeja">
            <ArrowLeft className="size-4" />
          </Link>
          <div className="min-w-[12rem] flex-1">
            <h1 className="truncate text-[14px] font-semibold">{name}</h1>
            <p className="flex items-center gap-1.5 text-[12px] text-ink-2">
              <span>+{c.wa_id}</span>
              <span className="text-ink-3">·</span>
              <span>{STAGE_LABEL[c.stage]}</span>
              {c.status === "closed" && <Badge>Cerrada</Badge>}
              {paused && <Badge tone="warn">IA en pausa {relTime(c.ai_paused_until)}</Badge>}
            </p>
          </div>
          {canWrite && (
            <div className="flex flex-wrap items-center gap-2">
              <ModeSwitch conversationId={id} mode={c.mode} />
              <AssignSelect conversationId={id} current={c.assigned_to} members={d.members as never} />
              {c.status === "closed" ? <ConversationOp conversationId={id} op="reopen" label="Reabrir" /> : <ConversationOp conversationId={id} op="close" label="Cerrar" />}
              {c.mode !== "manual" && !paused && <ConversationOp conversationId={id} op="pause" label="Pausar IA 1 h" extra={{ hours: "1" }} />}
            </div>
          )}
        </header>

        {c.handoff_reason && c.mode === "manual" && (
          <div className={`flex flex-wrap items-center gap-3 border-b px-4 py-2 text-[12.5px] ${c.priority === "urgent" ? "border-danger/20 bg-danger-soft" : "border-warn/20 bg-warn-soft"}`}>
            <span className="flex-1">
              <span className="font-medium">Requiere atención:</span> {REASON[c.handoff_reason as HandoffReason] ?? c.handoff_reason}
              {c.handoff_at && <span className="text-ink-2"> · {relTime(c.handoff_at)}</span>}
            </span>
            {canWrite && <RetryAi conversationId={id} />}
          </div>
        )}

        <AutoScroll count={d.messages.length}>
          {d.messages.length === 0 ? <p className="text-center text-[12.5px] text-ink-3">Sin mensajes.</p> : <MessageList messages={d.messages as never} tz={ctx.org.timezone} canTeach={can(ctx, "manager")} />}
          {c.ai_status === "thinking" && <p className="mx-auto mt-3 max-w-3xl text-[12px] text-accent">La IA está preparando una respuesta…</p>}
        </AutoScroll>

        {windowOpen && closes && (closes.getTime() - Date.now()) / 3600_000 < 3 && (
          <p className="border-t border-line bg-warn-soft px-4 py-1.5 text-[12px] text-warn">La ventana de 24 h se cierra {relTime(closes)}. Después sólo podrás usar plantillas.</p>
        )}
        {c.wa_status !== "connected" && <p className="border-t border-line bg-danger-soft px-4 py-1.5 text-[12px] text-danger">El número de WhatsApp no está conectado: los mensajes quedarán en cola.</p>}
        {canWrite && d.draft && <DraftCard draft={d.draft as never} windowOpen={windowOpen} />}
        {canWrite ? (
          <Composer conversationId={id} windowOpen={windowOpen} quickReplies={d.quickReplies as never} templates={d.templates as never} mode={c.mode} customerName={name} />
        ) : (
          <p className="border-t border-line p-3 text-[12.5px] text-ink-3">Tienes acceso de sólo lectura.</p>
        )}
      </section>
      <aside className="hidden w-[300px] shrink-0 overflow-y-auto border-l border-line bg-surface lg:block">
        <CustomerPanel d={d} currency={ctx.org.currency} />
      </aside>
    </div>
  );
}
