"use client";
import { useActionState, useState } from "react";
import clsx from "clsx";
import { decideDraft, retryWithAi, setConversationMode, updateConversation } from "@/server/actions/inbox";
import type { ActionState } from "@/server/actions/types";
import { FormMessage, SubmitButton } from "@/components/ui/client";
import { buttonClass } from "@/components/ui";

const MODES = [
  { id: "auto", label: "Automático", hint: "La IA responde sola" },
  { id: "copilot", label: "Copiloto", hint: "La IA propone, tú apruebas" },
  { id: "manual", label: "Manual", hint: "Sólo responde el equipo" },
] as const;

export function ModeSwitch({ conversationId, mode, disabled }: { conversationId: string; mode: string; disabled?: boolean }) {
  const [state, action, pending] = useActionState(setConversationMode, { ok: false } as ActionState);
  return (
    <form action={action}>
      <input type="hidden" name="conversation_id" value={conversationId} />
      <div role="radiogroup" aria-label="Modo de atención" className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="submit"
            name="mode"
            value={m.id}
            role="radio"
            aria-checked={mode === m.id}
            title={m.hint}
            disabled={disabled || pending}
            className={clsx("h-6 rounded-[4px] px-2 text-[12px] font-medium", mode === m.id ? "bg-ink text-white" : "text-ink-2 hover:text-ink")}
          >
            {m.label}
          </button>
        ))}
      </div>
      {state.error && <FormMessage state={state} />}
    </form>
  );
}

export function RetryAi({ conversationId }: { conversationId: string }) {
  const [state, action] = useActionState(retryWithAi, { ok: false } as ActionState);
  return (
    <form action={action} className="inline">
      <input type="hidden" name="conversation_id" value={conversationId} />
      <SubmitButton variant="secondary" size="sm" pendingText="…">
        Devolver a la IA
      </SubmitButton>
      {state.error && <FormMessage state={state} />}
    </form>
  );
}

export function ConversationOp({ conversationId, op, label, extra, variant = "ghost" }: { conversationId: string; op: string; label: string; extra?: Record<string, string>; variant?: "ghost" | "secondary" | "danger" }) {
  const [state, action, pending] = useActionState(updateConversation, { ok: false } as ActionState);
  return (
    <form action={action} className="inline">
      <input type="hidden" name="conversation_id" value={conversationId} />
      <input type="hidden" name="op" value={op} />
      {extra && Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button type="submit" disabled={pending} className={buttonClass(variant, "sm")}>
        {label}
      </button>
      {state.error && <FormMessage state={state} />}
    </form>
  );
}

export function AssignSelect({ conversationId, current, members }: { conversationId: string; current: string | null; members: { user_id: string; name: string }[] }) {
  const [, action] = useActionState(updateConversation, { ok: false } as ActionState);
  return (
    <form action={action}>
      <input type="hidden" name="conversation_id" value={conversationId} />
      <input type="hidden" name="op" value="assign" />
      <select
        name="user_id"
        defaultValue={current ?? ""}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="h-7 max-w-40 rounded-md border border-line-strong bg-surface px-1.5 text-[12.5px]"
        aria-label="Asignar a"
      >
        <option value="">Sin asignar</option>
        {members.map((m) => (
          <option key={m.user_id} value={m.user_id}>
            {m.name}
          </option>
        ))}
      </select>
    </form>
  );
}

export function DraftCard({ draft, windowOpen }: { draft: { id: string; body: string; attachments: unknown[] }; windowOpen: boolean }) {
  const [state, action] = useActionState(decideDraft, { ok: false } as ActionState);
  const [body, setBody] = useState(draft.body);
  return (
    <form action={action} className="border-t border-info/25 bg-info-soft/60 p-3">
      <input type="hidden" name="draft_id" value={draft.id} />
      <p className="mb-1.5 text-[12px] font-medium text-info">Respuesta sugerida por la IA · revísala antes de enviar</p>
      <textarea name="body" value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(8, body.split("\n").length + 1)} className="w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-[13.5px] leading-relaxed" />
      {draft.attachments.length > 0 && <p className="mt-1 text-[12px] text-ink-2">Incluye {draft.attachments.length} producto(s) con fotos.</p>}
      <div className="mt-2 flex gap-2">
        <SubmitButton name="decision" value="send" size="sm" disabled={!windowOpen} pendingText="Enviando…">
          {body === draft.body ? "Aprobar y enviar" : "Enviar editado"}
        </SubmitButton>
        <button type="submit" name="decision" value="discard" className={buttonClass("ghost", "sm")}>
          Descartar
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
