"use client";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { Paperclip, Send, X } from "lucide-react";
import { buttonClass } from "@/components/ui";
import { FormMessage, SubmitButton } from "@/components/ui/client";
import { sendAgentMessage, sendTemplateMessage } from "@/server/actions/inbox";
import type { ActionState } from "@/server/actions/types";

type QR = { shortcut: string; body: string };
type Tpl = { id: string; name: string; language: string; category: string; components: { type: string; text?: string }[] };

export function Composer({ conversationId, windowOpen, quickReplies, templates, mode, customerName }: { conversationId: string; windowOpen: boolean; quickReplies: QR[]; templates: Tpl[]; mode: string; customerName: string }) {
  if (!windowOpen) return <TemplateComposer conversationId={conversationId} templates={templates} />;
  return <TextComposer conversationId={conversationId} quickReplies={quickReplies} mode={mode} customerName={customerName} />;
}

function TextComposer({ conversationId, quickReplies, mode, customerName }: { conversationId: string; quickReplies: QR[]; mode: string; customerName: string }) {
  const [state, action] = useActionState(sendAgentMessage, { ok: false } as ActionState);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sel, setSel] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  const slash = text.startsWith("/") && !text.includes(" ") ? text.slice(1).toLowerCase() : null;
  const matches = useMemo(() => (slash === null ? [] : quickReplies.filter((q) => q.shortcut.startsWith(slash)).slice(0, 6)), [slash, quickReplies]);

  // Tras enviar con éxito: limpiar el borrador (ajuste de estado durante el render, patrón recomendado por React)
  const [sentAt, setSentAt] = useState(state.at);
  if (state.ok && state.at && state.at !== sentAt) {
    setSentAt(state.at);
    setText("");
    setFile(null);
  }
  useEffect(() => {
    if (state.ok && state.at) {
      if (fileInput.current) fileInput.current.value = "";
      area.current?.focus();
    }
  }, [state]);

  const pick = (q: QR) => {
    setText(q.body.replaceAll("{{nombre}}", customerName.split(" ")[0] ?? ""));
    setSel(0);
    area.current?.focus();
  };

  return (
    <form ref={form} action={action} className="border-t border-line bg-surface p-3">
      <input type="hidden" name="conversation_id" value={conversationId} />
      {mode === "auto" && <p className="mb-2 text-[12px] text-ink-3">Al enviar un mensaje, la IA dejará de responder en esta conversación (modo manual).</p>}
      {matches.length > 0 && (
        <ul className="mb-2 overflow-hidden rounded-md border border-line" role="listbox" aria-label="Respuestas rápidas">
          {matches.map((q, i) => (
            <li key={q.shortcut} role="option" aria-selected={i === sel}>
              <button type="button" onMouseDown={(e) => (e.preventDefault(), pick(q))} className={`flex w-full gap-2 px-2.5 py-1.5 text-left text-[12.5px] ${i === sel ? "bg-subtle" : ""}`}>
                <span className="font-mono text-ink-2">/{q.shortcut}</span>
                <span className="truncate text-ink-3">{q.body}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {file && (
        <div className="mb-2 inline-flex items-center gap-2 rounded-md border border-line bg-subtle px-2 py-1 text-[12px]">
          <Paperclip className="size-3" /> <span className="max-w-60 truncate">{file.name}</span>
          <button type="button" onClick={() => (setFile(null), fileInput.current && (fileInput.current.value = ""))} aria-label="Quitar adjunto">
            <X className="size-3" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <label className={buttonClass("ghost", "md", "size-8 shrink-0 cursor-pointer px-0")} title="Adjuntar archivo (máx. 16 MB)">
          <Paperclip className="size-4" />
          <span className="sr-only">Adjuntar archivo</span>
          <input ref={fileInput} type="file" name="file" className="sr-only" accept="image/*,video/mp4,application/pdf,.doc,.docx,.xls,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <textarea
          ref={area}
          name="body"
          rows={1}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === "ArrowDown") return e.preventDefault(), setSel((s) => (s + 1) % matches.length);
              if (e.key === "ArrowUp") return e.preventDefault(), setSel((s) => (s - 1 + matches.length) % matches.length);
              if (e.key === "Enter" || e.key === "Tab") return e.preventDefault(), pick(matches[sel]);
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (text.trim() || file) form.current?.requestSubmit();
            }
          }}
          placeholder="Escribe un mensaje…  (/ para respuestas rápidas)"
          className="max-h-40 min-h-8 flex-1 resize-none rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-[13.5px] leading-snug focus:border-ink/40 focus:outline-none"
          style={{ fieldSizing: "content" } as React.CSSProperties}
          aria-label="Mensaje"
        />
        <SubmitButton className="size-8 shrink-0 px-0" pendingText="…">
          <Send className="size-4" />
          <span className="sr-only">Enviar</span>
        </SubmitButton>
      </div>
      {state.error && <FormMessage state={state} />}
    </form>
  );
}

function TemplateComposer({ conversationId, templates }: { conversationId: string; templates: Tpl[] }) {
  const [id, setId] = useState(templates[0]?.id ?? "");
  const tpl = templates.find((t) => t.id === id);
  const body = tpl?.components.find((c) => c.type === "BODY")?.text ?? "";
  const vars = [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  return (
    <div className="border-t border-line bg-surface p-3">
      <p className="text-[12.5px] text-ink-2">Han pasado más de 24 h desde el último mensaje del cliente. WhatsApp sólo permite iniciar con una plantilla aprobada.</p>
      {templates.length === 0 ? (
        <p className="mt-2 text-[12.5px] text-warn">No hay plantillas aprobadas. Créalas en WhatsApp Manager y sincronízalas en Ajustes → WhatsApp.</p>
      ) : (
        <form action={async (fd) => void (await sendTemplateMessage({ ok: false }, fd))} className="mt-2 grid gap-2">
          <input type="hidden" name="conversation_id" value={conversationId} />
          <select name="template_id" value={id} onChange={(e) => setId(e.target.value)} className="h-8 rounded-md border border-line-strong bg-surface px-2 text-[13px]">
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.language} · {t.category.toLowerCase()}
              </option>
            ))}
          </select>
          {body && <p className="rounded-md bg-subtle px-2.5 py-2 text-[12.5px] whitespace-pre-wrap text-ink-2">{body}</p>}
          {vars.map((v) => (
            <input key={`${id}-${v}`} name="param" required placeholder={`Variable {{${v}}}`} className="h-8 rounded-md border border-line-strong px-2.5 text-[13px]" />
          ))}
          <div>
            <SubmitButton pendingText="Enviando…">Enviar plantilla</SubmitButton>
          </div>
        </form>
      )}
    </div>
  );
}
