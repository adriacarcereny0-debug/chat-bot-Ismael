"use client";
import { useActionState } from "react";
import { approveSellerReply } from "@/server/actions/ai";
import type { ActionState } from "@/server/actions/types";

/** Convierte una respuesta del equipo en "respuesta aprobada" que la IA reutilizará. */
export function ApproveReply({ messageId }: { messageId: string }) {
  const [s, action, pending] = useActionState(approveSellerReply, { ok: false } as ActionState);
  if (s.ok) return <span className="mr-auto text-accent">Guardada como respuesta aprobada</span>;
  return (
    <form action={action} className="mr-auto">
      <input type="hidden" name="message_id" value={messageId} />
      <button type="submit" disabled={pending} className="hover:text-ink hover:underline" title={s.error ?? "La IA podrá usar esta respuesta en casos parecidos"}>
        {pending ? "Guardando…" : s.error ? "Error al guardar" : "Enseñar a la IA"}
      </button>
    </form>
  );
}
