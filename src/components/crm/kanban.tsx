"use client";
import { useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Lock } from "lucide-react";
import { moveCustomerStage } from "@/server/actions/crm";

export type Card = { id: string; name: string; stage: string; intent: number; locked: boolean; lastContact: string | null; value: string | null; conversationId: string | null; handoff: boolean };

export function Kanban({ columns, cards, canEdit }: { columns: { id: string; label: string }[]; cards: Card[]; canEdit: boolean }) {
  const [items, move] = useOptimistic(cards, (state, { id, stage }: { id: string; stage: string }) => state.map((c) => (c.id === id ? { ...c, stage, locked: true } : c)));
  const [, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const drop = (stage: string, id: string) => {
    setOver(null);
    const card = items.find((c) => c.id === id);
    if (!card || card.stage === stage) return;
    start(async () => {
      move({ id, stage });
      const r = await moveCustomerStage(id, stage);
      setError(r.ok ? null : (r.error ?? "No se pudo mover"));
    });
  };

  return (
    <>
      {error && <p className="mb-2 text-[12.5px] text-danger">{error}</p>}
      <div className="flex gap-3 overflow-x-auto pb-4">
        {columns.map((col) => {
          const list = items.filter((c) => c.stage === col.id);
          return (
            <section
              key={col.id}
              aria-label={col.label}
              onDragOver={(e) => {
                if (!canEdit) return;
                e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
              onDrop={(e) => drop(col.id, e.dataTransfer.getData("text/plain"))}
              className={clsx("flex w-64 shrink-0 flex-col rounded-lg border bg-subtle/60", over === col.id ? "border-ink/30 bg-subtle" : "border-line")}
            >
              <h2 className="flex items-center justify-between px-3 pt-2.5 pb-2 text-[12.5px] font-semibold">
                {col.label}
                <span className="font-normal text-ink-3 tabular">{list.length}</span>
              </h2>
              <ul className="grid max-h-[calc(100dvh-14rem)] content-start gap-1.5 overflow-y-auto px-2 pb-2">
                {list.map((c) => (
                  <li
                    key={c.id}
                    draggable={canEdit}
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)}
                    className={clsx("rounded-md border border-line bg-surface px-2.5 py-2", canEdit && "cursor-grab active:cursor-grabbing")}
                  >
                    <div className="flex items-center gap-1.5">
                      <Link href={`/crm/${c.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">
                        {c.name}
                      </Link>
                      {c.locked && <Lock className="size-3 text-ink-3" aria-label="Etapa fijada manualmente" />}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11.5px] text-ink-3">
                      <span title="Intención de compra" className="tabular">
                        {c.intent}/100
                      </span>
                      {c.value && <span className="tabular text-ink-2">{c.value}</span>}
                      {c.handoff && <span className="text-warn">persona</span>}
                      <span className="ml-auto">{c.lastContact}</span>
                    </div>
                    {/* Alternativa accesible al arrastre */}
                    {canEdit && (
                      <select
                        aria-label={`Mover ${c.name} a otra etapa`}
                        value={c.stage}
                        onChange={(e) => drop(e.target.value, c.id)}
                        className="mt-1.5 h-6 w-full rounded border border-transparent bg-transparent text-[11.5px] text-ink-3 hover:border-line focus:border-line"
                      >
                        {columns.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
