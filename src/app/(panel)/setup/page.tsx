import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { requirePage } from "@/server/auth";
import { Badge, Input, Notice, Page, PageHeader, Section, buttonClass, cx } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { setupSteps } from "@/server/queries/setup";
import { HANDOFF_LABELS, type HandoffReason } from "@/domain/handoff/detector";
import { sandboxTranscript } from "@/server/simulator";
import { activateAutoReplies, simulatorReset, simulatorSend } from "@/server/actions/setup";
import { shortTime } from "@/lib/format";

export const metadata = { title: "Puesta en marcha" };

const TIER: Record<string, string> = { direct: "sin IA", economy: "económico", standard: "intermedio", advanced: "avanzado" };

export default async function SetupPage() {
  const ctx = await requirePage("admin");
  const [{ steps, aiKey, testMode, aiEnabled }, sim] = await Promise.all([setupSteps(ctx.orgId), sandboxTranscript(ctx.orgId)]);
  const done = steps.filter((s) => s.done).length;
  const ready = steps.find((s) => s.key === "whatsapp")!.done && steps.find((s) => s.key === "catalog")!.done && (steps.find((s) => s.key === "shipping")?.done ?? true);

  return (
    <>
      <PageHeader title="Puesta en marcha" description={`${done} de ${steps.length} pasos completados. Puedes hacerlos en cualquier orden y volver cuando quieras.`} />
      <Page className="grid max-w-4xl gap-8">
        <ol className="grid gap-2">
          {steps.map((s, i) => (
            <li key={s.key} className="flex items-start gap-3 rounded-lg border border-line bg-panel p-3.5">
              {s.done ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-accent" aria-label="Completado" /> : <Circle className="mt-0.5 size-5 shrink-0 text-ink-3" aria-label="Pendiente" />}
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">{i + 1}. {s.title}</p>
                <p className="text-[13px] text-ink-2">{s.detail}</p>
              </div>
              <Link href={s.href} className={buttonClass(s.done ? "ghost" : "secondary", "sm")}>{s.done ? "Revisar" : s.cta}</Link>
            </li>
          ))}
        </ol>

        <Section title={`${steps.findIndex((s) => s.key === "test") + 1}. Prueba el chatbot`} description="Escribe como lo haría un cliente («busco un canapé de 150», «¿tenéis el sofá en gris?», «quiero hablar con una persona»). Se usan tu catálogo, precios y reglas reales, pero nada sale por WhatsApp.">
          <div id="simulador" className="grid gap-3">
            {!aiKey && <Notice tone="warn">Falta la clave del proveedor de IA: sólo funcionarán las respuestas directas (saludo, horario, dirección, preguntas frecuentes). Añádela en Ajustes → Integraciones.</Notice>}
            {!aiEnabled && <Notice tone="danger">La IA está detenida (parada de emergencia). El simulador mostrará el traspaso al equipo.</Notice>}
            <div className="grid max-h-[480px] gap-2 overflow-y-auto rounded-lg border border-line bg-subtle p-3" aria-live="polite">
              {sim.messages.length === 0 ? <p className="text-[13px] text-ink-3">Aún no hay mensajes. Empieza saludando.</p> : sim.messages.map((m) => {
                const meta = (m.ai_meta ?? {}) as { tier?: string; escalated?: boolean };
                return (
                  <div key={m.id} className={cx("max-w-[80%] rounded-lg px-3 py-2 text-[13.5px] whitespace-pre-wrap", m.direction === "in" ? "justify-self-start bg-panel" : "justify-self-end bg-accent-soft")}>
                    {m.body ?? <em className="text-ink-3">[{m.direction === "in" ? "mensaje" : "adjunto"}]</em>}
                    <p className="mt-1 text-[11px] text-ink-3">
                      {shortTime(m.created_at)}
                      {m.direction === "out" && m.sender === "ai" && meta.tier && ` · modelo ${TIER[meta.tier] ?? meta.tier}${meta.escalated ? " (reintentado)" : ""}`}
                      {m.status === "cancelled" && ` · no enviado: ${m.error ?? ""}`}
                    </p>
                  </div>
                );
              })}
              {sim.conversation?.mode === "manual" && <p className="justify-self-center text-[12px] text-warn">La conversación pasó al equipo{sim.conversation.handoff_reason ? `: ${!aiKey && sim.conversation.handoff_reason === "ai_error" ? "no hay clave de IA para responder esa pregunta" : (HANDOFF_LABELS[sim.conversation.handoff_reason as HandoffReason] ?? sim.conversation.handoff_reason).toLowerCase()}` : ""}. Con un cliente real recibirías un aviso.</p>}
            </div>
            <ActionForm action={simulatorSend} resetOnSuccess className="grid gap-2">
              <div className="flex gap-2">
                <div className="min-w-0 flex-1"><Input name="text" placeholder="Escribe como un cliente…" maxLength={1000} required aria-label="Mensaje de prueba" autoComplete="off" /></div>
                <SubmitButton pendingText="Pensando…">Enviar</SubmitButton>
              </div>
            </ActionForm>
            {sim.messages.length > 0 && (
              <ActionForm action={simulatorReset}>
                <ConfirmSubmit variant="ghost" message="¿Borrar la conversación de prueba y empezar de nuevo?">Reiniciar la prueba</ConfirmSubmit>
              </ActionForm>
            )}
          </div>
        </Section>

        <Section title={`${steps.findIndex((s) => s.key === "activate") + 1}. Activa las respuestas automáticas`} description="Mientras estés en modo prueba el asistente trabaja pero no envía nada a clientes reales (sólo a tus números de prueba). Puedes volver al modo prueba o usar la parada de emergencia en cualquier momento.">
          <div id="activar" className="grid gap-3">
            {testMode ? (
              <>
                {!ready && <Notice tone="warn">Para activar necesitas: WhatsApp conectado{steps.some((s) => s.key === "shipping") ? ", al menos un producto y una zona de transporte" : " y al menos un producto"}.</Notice>}
                <ActionForm action={activateAutoReplies}>
                  <ConfirmSubmit variant="primary" size="md" message="A partir de ahora el asistente responderá a tus clientes reales por WhatsApp. ¿Activar?">Activar respuestas automáticas</ConfirmSubmit>
                </ActionForm>
              </>
            ) : <p className="flex items-center gap-2 text-[13px]"><Badge tone="accent">Activo</Badge> El asistente atiende a tus clientes. Control fino en Ajustes → Seguridad comercial.</p>}
          </div>
        </Section>
      </Page>
    </>
  );
}
