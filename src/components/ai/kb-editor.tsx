"use client";
import { useState } from "react";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { saveKbDocument } from "@/server/actions/ai";

export const KB_KINDS: Record<string, string> = {
  faq: "Pregunta frecuente",
  approved_answer: "Respuesta aprobada",
  policy: "Política",
  shipping: "Envíos",
  rates: "Tarifas y condiciones",
  sales_argument: "Argumentario de venta",
  example_conversation: "Conversación de ejemplo",
  seller_reply: "Respuesta de vendedor",
  other: "Otro",
};

export function KbEditor({ doc }: { doc?: { id: string; kind: string; title: string; content: string; question: string | null } }) {
  const [kind, setKind] = useState(doc?.kind ?? "faq");
  const qa = kind === "faq" || kind === "approved_answer";
  return (
    <ActionForm action={saveKbDocument} resetOnSuccess={!doc} className="grid gap-3">
      {doc && <input type="hidden" name="id" value={doc.id} />}
      <div className="grid gap-3 md:grid-cols-[200px_1fr]">
        <Field label="Tipo">
          <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(KB_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Título"><Input name="title" defaultValue={doc?.title} required maxLength={200} /></Field>
      </div>
      {qa && <Field label="Pregunta del cliente"><Input name="question" defaultValue={doc?.question ?? ""} placeholder="¿Hacéis financiación?" required /></Field>}
      <Field label={qa ? "Respuesta" : "Contenido"} hint={kind === "example_conversation" ? "Anonimiza nombres, teléfonos y direcciones antes de pegarla." : "No incluyas precios ni stock: la IA los consulta en el catálogo en tiempo real."}>
        <Textarea name="content" rows={qa ? 4 : 10} defaultValue={doc?.content} required />
      </Field>
      {kind === "example_conversation" && <Checkbox name="authorized" defaultChecked={false} label="Tengo autorización para usar esta conversación como ejemplo" />}
      <div><SubmitButton size="sm" pendingText="Indexando…">{doc ? "Guardar y reindexar" : "Añadir"}</SubmitButton></div>
    </ActionForm>
  );
}
