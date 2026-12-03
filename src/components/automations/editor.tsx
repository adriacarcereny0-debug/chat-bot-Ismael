"use client";
import { useRef, useState } from "react";
import { Plus, X, Clock, Filter, Send } from "lucide-react";
import { Checkbox, Field, Input, Select, Textarea, cx } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { saveAutomation } from "@/server/actions/automations";

type Cond = { field: string; op: string; value: unknown };
type Act = { type: string; text?: string; name?: string; language?: string; body_params?: string[]; value?: string; user_id?: string };
export type AutomationDraft = {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: { event: string; delay_hours: number };
  conditions: Cond[];
  actions: Act[];
  quiet_hours: { start: string; end: string } | null;
  max_runs_per_customer: number;
  cooldown_hours: number;
  requires_marketing_consent: boolean;
};
export type TemplateOpt = { name: string; language: string; status: string; category: string; params: number };

const TRIGGERS: Record<string, { label: string; delay: string; vars: string[] }> = {
  no_reply: { label: "El cliente no responde", delay: "horas desde nuestro último mensaje", vars: ["nombre"] },
  quote_pending: { label: "Presupuesto enviado sin respuesta", delay: "horas desde el presupuesto", vars: ["nombre", "presupuesto", "importe"] },
  payment_pending: { label: "Pedido pendiente de pago", delay: "horas desde el pedido", vars: ["nombre", "pedido", "importe", "enlace_pago"] },
  reservation_expiring: { label: "Reserva a punto de caducar", delay: "horas antes de caducar", vars: ["nombre", "producto"] },
  back_in_stock: { label: "Vuelve el stock de un producto que pidió", delay: "horas de espera", vars: ["nombre", "producto"] },
  post_sale: { label: "Pedido entregado (posventa)", delay: "horas desde la entrega", vars: ["nombre", "pedido", "importe"] },
};
const STAGES: Record<string, string> = { new: "Nuevo", interested: "Interesado", awaiting_reply: "Pendiente de respuesta", high_intent: "Alta intención", negotiating: "Negociando", pending_payment: "Pendiente de pago", won: "Venta completada", recurring: "Recurrente", lost: "Perdido" };
const FIELDS: Record<string, { label: string; ops: Record<string, string>; def: Cond }> = {
  "customer.stage": { label: "Etapa del cliente", ops: { in: "es una de", not_in: "no es ninguna de" }, def: { field: "customer.stage", op: "in", value: ["interested"] } },
  "customer.tags": { label: "Etiquetas", ops: { contains: "incluye" }, def: { field: "customer.tags", op: "contains", value: "" } },
  "customer.intent_score": { label: "Intención de compra (0-100)", ops: { gte: "≥", lte: "≤" }, def: { field: "customer.intent_score", op: "gte", value: 60 } },
  "customer.marketing_opt_in": { label: "Consentimiento comercial", ops: { eq: "es" }, def: { field: "customer.marketing_opt_in", op: "eq", value: true } },
  "conversation.mode": { label: "Modo de la conversación", ops: { eq: "es", neq: "no es" }, def: { field: "conversation.mode", op: "eq", value: "auto" } },
  "order.total_cents": { label: "Importe del pedido (€)", ops: { gte: "≥", lte: "≤" }, def: { field: "order.total_cents", op: "gte", value: 50000 } },
  "quote.total_cents": { label: "Importe del presupuesto (€)", ops: { gte: "≥", lte: "≤" }, def: { field: "quote.total_cents", op: "gte", value: 50000 } },
};
const ACTIONS: Record<string, { label: string; def: Act }> = {
  send_message: { label: "Enviar mensaje (dentro de 24 h)", def: { type: "send_message", text: "" } },
  send_template: { label: "Enviar plantilla aprobada", def: { type: "send_template", name: "", language: "es", body_params: [] } },
  set_stage: { label: "Cambiar etapa", def: { type: "set_stage", value: "lost" } },
  add_tag: { label: "Añadir etiqueta", def: { type: "add_tag", value: "" } },
  notify_team: { label: "Avisar al equipo", def: { type: "notify_team", text: "" } },
  assign_to: { label: "Asignar a", def: { type: "assign_to", user_id: "" } },
};

function Step({ icon: Icon, label, children, last }: { icon: typeof Clock; label: string; children: React.ReactNode; last?: boolean }) {
  return (
    <div className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-3">
      {!last && <span className="absolute top-8 bottom-[-12px] left-[13.5px] w-px bg-line-strong" aria-hidden />}
      <span className="z-10 grid size-7 place-items-center rounded-full border border-line-strong bg-surface text-ink-2"><Icon className="size-3.5" /></span>
      <div className="min-w-0 pb-6">
        <p className="mb-2 pt-1 text-[11.5px] font-medium tracking-wide text-ink-3 uppercase">{label}</p>
        {children}
      </div>
    </div>
  );
}

export function AutomationEditor({ initial, templates, members }: { initial: AutomationDraft; templates: TemplateOpt[]; members: { id: string; name: string }[] }) {
  const [a, setA] = useState<AutomationDraft>(initial);
  const lastText = useRef<HTMLTextAreaElement | null>(null);
  const set = (p: Partial<AutomationDraft>) => setA((x) => ({ ...x, ...p }));
  const setCond = (i: number, c: Cond) => set({ conditions: a.conditions.map((x, j) => (j === i ? c : x)) });
  const setAct = (i: number, c: Act) => set({ actions: a.actions.map((x, j) => (j === i ? c : x)) });
  const trig = TRIGGERS[a.trigger.event];
  const insertVar = (i: number, v: string) => {
    const act = a.actions[i];
    const el = lastText.current;
    const t = act.text ?? "";
    const pos = el && document.activeElement === el ? el.selectionStart : t.length;
    setAct(i, { ...act, text: `${t.slice(0, pos)}{{${v}}}${t.slice(pos)}` });
  };
  const payload = JSON.stringify({
    ...a,
    conditions: a.conditions,
    actions: a.actions.map((x) => (x.type === "send_template" ? { ...x, body_params: (x.body_params ?? []).filter((p) => p !== "") } : x)),
  });
  const hasMarketingTpl = a.actions.some((x) => x.type === "send_template" && templates.find((t) => t.name === x.name && t.language === x.language)?.category === "MARKETING");

  return (
    <ActionForm action={saveAutomation} className="grid max-w-5xl gap-8 lg:grid-cols-[minmax(0,1fr)_300px]">
      {a.id && <input type="hidden" name="id" value={a.id} />}
      <input type="hidden" name="payload" value={payload} />
      <div className="min-w-0">
        <div className="mb-6 grid gap-3">
          <Input value={a.name} onChange={(e) => set({ name: e.target.value })} placeholder="Nombre de la automatización" className="h-9 text-[15px] font-medium" aria-label="Nombre" />
          <Input value={a.description} onChange={(e) => set({ description: e.target.value })} placeholder="Descripción (opcional)" aria-label="Descripción" />
        </div>

        <Step icon={Clock} label="Cuando">
          <div className="grid gap-2 rounded-lg border border-line bg-surface p-3">
            <Select value={a.trigger.event} onChange={(e) => set({ trigger: { ...a.trigger, event: e.target.value } })} aria-label="Disparador">
              {Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
            <div className="flex items-center gap-2 text-[13px] text-ink-2">
              <Input type="number" min={0} max={1440} value={a.trigger.delay_hours} onChange={(e) => set({ trigger: { ...a.trigger, delay_hours: Number(e.target.value) } })} className="w-20" aria-label="Horas" />
              <span>{trig.delay}</span>
            </div>
          </div>
        </Step>

        <Step icon={Filter} label="Sólo si">
          <div className="grid gap-2">
            {a.conditions.length === 0 && <p className="text-[12.5px] text-ink-3">Sin condiciones: se aplica a todos los clientes del disparador.</p>}
            {a.conditions.map((c, i) => {
              const f = FIELDS[c.field];
              return (
                <div key={i} className="grid items-start gap-2 rounded-lg border border-line bg-surface p-2.5 md:grid-cols-[190px_130px_minmax(0,1fr)_32px]">
                  <Select value={c.field} onChange={(e) => setCond(i, FIELDS[e.target.value].def)} aria-label="Campo">
                    {Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </Select>
                  <Select value={c.op} onChange={(e) => setCond(i, { ...c, op: e.target.value })} aria-label="Operador">
                    {Object.entries(f.ops).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                  <div className="min-w-0">
                    {c.field === "customer.stage" ? (
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(STAGES).map(([k, v]) => {
                          const on = (c.value as string[]).includes(k);
                          return (
                            <button key={k} type="button" onClick={() => setCond(i, { ...c, value: on ? (c.value as string[]).filter((x) => x !== k) : [...(c.value as string[]), k] })}
                              className={cx("h-6 rounded-[4px] border px-1.5 text-[12px]", on ? "border-accent/30 bg-accent-soft text-accent" : "border-line text-ink-2 hover:bg-subtle")} aria-pressed={on}>{v}</button>
                          );
                        })}
                      </div>
                    ) : c.field === "customer.marketing_opt_in" ? (
                      <Select value={String(c.value)} onChange={(e) => setCond(i, { ...c, value: e.target.value === "true" })} aria-label="Valor"><option value="true">Sí</option><option value="false">No</option></Select>
                    ) : c.field === "conversation.mode" ? (
                      <Select value={String(c.value)} onChange={(e) => setCond(i, { ...c, value: e.target.value })} aria-label="Valor"><option value="auto">Automático</option><option value="copilot">Copiloto</option><option value="manual">Manual</option></Select>
                    ) : c.field.endsWith("total_cents") ? (
                      <Input inputMode="decimal" value={Number(c.value) / 100} onChange={(e) => setCond(i, { ...c, value: Math.round(Number(e.target.value.replace(",", ".")) * 100) || 0 })} aria-label="Importe" />
                    ) : c.field === "customer.intent_score" ? (
                      <Input type="number" min={0} max={100} value={Number(c.value)} onChange={(e) => setCond(i, { ...c, value: Number(e.target.value) })} aria-label="Valor" />
                    ) : (
                      <Input value={String(c.value)} onChange={(e) => setCond(i, { ...c, value: e.target.value })} placeholder="vip" aria-label="Etiqueta" />
                    )}
                  </div>
                  <button type="button" onClick={() => set({ conditions: a.conditions.filter((_, j) => j !== i) })} className="grid size-8 place-items-center rounded text-ink-3 hover:bg-subtle hover:text-ink" aria-label="Quitar condición"><X className="size-4" /></button>
                </div>
              );
            })}
            <button type="button" onClick={() => set({ conditions: [...a.conditions, FIELDS["customer.stage"].def] })} className="flex w-fit items-center gap-1 text-[12.5px] text-ink-2 hover:text-ink"><Plus className="size-3.5" /> Añadir condición</button>
          </div>
        </Step>

        <Step icon={Send} label="Entonces" last>
          <div className="grid gap-2">
            {a.actions.map((act, i) => {
              const tpl = act.type === "send_template" ? templates.find((t) => t.name === act.name && t.language === act.language) : null;
              return (
                <div key={i} className="grid gap-2 rounded-lg border border-line bg-surface p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <Select value={act.type} onChange={(e) => setAct(i, ACTIONS[e.target.value].def)} className="max-w-72" aria-label="Acción">
                      {Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </Select>
                    <button type="button" onClick={() => set({ actions: a.actions.filter((_, j) => j !== i) })} className="grid size-8 place-items-center rounded text-ink-3 hover:bg-subtle hover:text-ink" aria-label="Quitar acción"><X className="size-4" /></button>
                  </div>
                  {act.type === "send_message" && (
                    <>
                      <Textarea ref={lastText} rows={3} value={act.text ?? ""} onChange={(e) => setAct(i, { ...act, text: e.target.value })} placeholder="Hola {{nombre}}, …" maxLength={1000} aria-label="Mensaje" />
                      <div className="flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
                        Variables:
                        {trig.vars.map((v) => <button key={v} type="button" onClick={() => insertVar(i, v)} className="rounded-[4px] border border-line px-1.5 font-mono text-[11.5px] text-ink-2 hover:bg-subtle">{`{{${v}}}`}</button>)}
                      </div>
                      <p className="text-[12px] text-ink-3">Si la ventana de 24 h está cerrada, el mensaje no se envía (WhatsApp exige plantilla). Para recontactar pasado ese plazo usa una plantilla aprobada.</p>
                    </>
                  )}
                  {act.type === "send_template" && (
                    <>
                      {templates.length === 0 ? <p className="text-[12.5px] text-warn">No hay plantillas sincronizadas. Ve a Ajustes → WhatsApp → Plantillas.</p> : (
                        <Select value={act.name ? `${act.name}|${act.language}` : ""} onChange={(e) => { const [name, language] = e.target.value.split("|"); setAct(i, { ...act, name, language, body_params: [] }); }} aria-label="Plantilla">
                          <option value="">Elige una plantilla…</option>
                          {templates.map((t) => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} · {t.language} · {t.category}{t.status !== "APPROVED" ? ` (${t.status})` : ""}</option>)}
                        </Select>
                      )}
                      {tpl && tpl.params > 0 && (
                        <div className="grid gap-1.5">
                          {Array.from({ length: tpl.params }, (_, k) => (
                            <div key={k} className="flex items-center gap-2"><span className="w-12 font-mono text-[12px] text-ink-3">{`{{${k + 1}}}`}</span>
                              <Input value={act.body_params?.[k] ?? ""} onChange={(e) => { const p = [...(act.body_params ?? [])]; p[k] = e.target.value; setAct(i, { ...act, body_params: p }); }} placeholder={trig.vars.map((v) => `{{${v}}}`).join(" ")} aria-label={`Parámetro ${k + 1}`} />
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  {act.type === "set_stage" && (
                    <Select value={act.value} onChange={(e) => setAct(i, { ...act, value: e.target.value })} aria-label="Etapa">{Object.entries(STAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
                  )}
                  {act.type === "add_tag" && <Input value={act.value ?? ""} onChange={(e) => setAct(i, { ...act, value: e.target.value })} placeholder="seguimiento" aria-label="Etiqueta" />}
                  {act.type === "notify_team" && <Input value={act.text ?? ""} onChange={(e) => setAct(i, { ...act, text: e.target.value })} placeholder="Llamar a {{nombre}}: presupuesto sin respuesta" aria-label="Aviso" />}
                  {act.type === "assign_to" && (
                    <Select value={act.user_id} onChange={(e) => setAct(i, { ...act, user_id: e.target.value })} aria-label="Persona"><option value="">Elige…</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
                  )}
                </div>
              );
            })}
            <button type="button" onClick={() => set({ actions: [...a.actions, ACTIONS.notify_team.def] })} className="flex w-fit items-center gap-1 text-[12.5px] text-ink-2 hover:text-ink"><Plus className="size-3.5" /> Añadir acción</button>
          </div>
        </Step>
      </div>

      <aside className="grid content-start gap-5 text-[13px]">
        <div className="grid gap-1">
          <Checkbox checked={a.enabled} onChange={(e) => set({ enabled: e.target.checked })} label="Activa" hint="Se evalúa cada pocos minutos." />
        </div>
        <div className="grid gap-2">
          <p className="text-[12px] font-medium text-ink-2">Horario de silencio</p>
          <Checkbox checked={!!a.quiet_hours} onChange={(e) => set({ quiet_hours: e.target.checked ? { start: "21:00", end: "09:30" } : null })} label="No enviar de noche" hint="Se pospone hasta el final del silencio (hora de la tienda)." />
          {a.quiet_hours && (
            <div className="flex items-center gap-2">
              <Input type="time" value={a.quiet_hours.start} onChange={(e) => set({ quiet_hours: { ...a.quiet_hours!, start: e.target.value } })} aria-label="Desde" />
              <span className="text-ink-3">a</span>
              <Input type="time" value={a.quiet_hours.end} onChange={(e) => set({ quiet_hours: { ...a.quiet_hours!, end: e.target.value } })} aria-label="Hasta" />
            </div>
          )}
        </div>
        <Field label="Máximo de veces por cliente"><Input type="number" min={1} max={20} value={a.max_runs_per_customer} onChange={(e) => set({ max_runs_per_customer: Number(e.target.value) })} /></Field>
        <Field label="Espera mínima entre envíos (horas)" hint="Anti-spam: nunca más de un mensaje automático en este intervalo."><Input type="number" min={1} value={a.cooldown_hours} onChange={(e) => set({ cooldown_hours: Number(e.target.value) })} /></Field>
        <Checkbox checked={a.requires_marketing_consent || hasMarketingTpl} disabled={hasMarketingTpl} onChange={(e) => set({ requires_marketing_consent: e.target.checked })} label="Sólo clientes con consentimiento comercial" hint={hasMarketingTpl ? "Obligatorio con plantillas de marketing." : "Recomendado para mensajes promocionales."} />
        <p className="text-[12px] text-ink-3">Nunca se envía a clientes dados de baja ni en conversaciones atendidas por una persona.</p>
        <div><SubmitButton>Guardar</SubmitButton></div>
      </aside>
    </ActionForm>
  );
}
