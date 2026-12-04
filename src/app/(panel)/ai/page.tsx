import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Checkbox, Field, Input, Notice, Page, Section, Select, Textarea } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { AiHeader } from "@/components/ai/header";
import { saveAiSettings } from "@/server/actions/ai";
import { LLM_PRICING } from "@/server/usage";
import { providerKey } from "@/ai/providers";
import { DEFAULT_MODELS } from "@/ai/routing";
import { salesEnabled } from "@/lib/env";

export const metadata = { title: "Asistente IA" };

const DAYS: [string, string][] = [["mon", "Lunes"], ["tue", "Martes"], ["wed", "Miércoles"], ["thu", "Jueves"], ["fri", "Viernes"], ["sat", "Sábado"], ["sun", "Domingo"]];
const LANGS: [string, string][] = [["es", "Español"], ["ca", "Català"], ["en", "English"], ["fr", "Français"], ["de", "Deutsch"], ["it", "Italiano"], ["pt", "Português"], ["eu", "Euskara"], ["gl", "Galego"], ["ro", "Română"], ["ar", "العربية"], ["zh", "中文"]];

export default async function AiPage() {
  const ctx = await requirePage("viewer");
  const [s] = await db()`select * from ai_settings where org_id = ${ctx.orgId}`;
  const editable = can(ctx, "admin");
  const [anthropicKey, openaiKey] = await Promise.all([providerKey(ctx.orgId, "anthropic"), providerKey(ctx.orgId, "openai")]);
  const rules = s.handoff_rules as Record<string, boolean | number | null>;
  const hours = s.business_hours as Record<string, [string, string][]>;
  return (
    <>
      <AiHeader active="/ai" />
      <Page>
        <ActionForm action={saveAiSettings} className="max-w-5xl">
          <fieldset disabled={!editable} className="contents">
            {!editable && <div className="mb-6"><Notice>Sólo administradores pueden modificar la configuración.</Notice></div>}
            {!anthropicKey && s.provider === "anthropic" && <div className="mb-6"><Notice tone="danger" title="Sin clave de Anthropic">La IA no puede responder. Añade la clave en Ajustes → Integraciones (o configura ANTHROPIC_API_KEY en la plataforma). Mientras tanto, las conversaciones pasan a una persona.</Notice></div>}
            <Section title="Identidad" description="Se presenta siempre como asistente virtual de la tienda; nunca se hace pasar por una persona.">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Nombre del asistente"><Input name="assistant_name" defaultValue={s.assistant_name} maxLength={40} /></Field>
                <Field label="Tono">
                  <Select name="tone" defaultValue={s.tone}><option value="formal">Formal (usted)</option><option value="cercano">Cercano (tú)</option><option value="muy_cercano">Muy cercano</option></Select>
                </Field>
                <Field label="Personalidad" className="md:col-span-2"><Textarea name="personality" rows={2} defaultValue={s.personality} maxLength={600} /></Field>
                <Field group label="Idiomas en los que puede atender" className="md:col-span-2" hint="Responde en el idioma del cliente si está en la lista; si no, en el primero.">
                  <div className="flex flex-wrap gap-x-4">
                    {LANGS.map(([k, l]) => <Checkbox key={k} name="languages" value={k} defaultChecked={(s.languages as string[]).includes(k)} label={l} />)}
                  </div>
                </Field>
              </div>
            </Section>
            <Section title="Instrucciones del negocio" description="Texto libre que la IA sigue al pie de la letra. No pongas aquí precios ni stock: se leen del catálogo.">
              <div className="grid gap-4">
                <Field label="Instrucciones personalizadas" hint="Ej.: «Ofrece siempre la almohada a juego cuando vendas un colchón». Máx. 4.000 caracteres."><Textarea name="custom_instructions" rows={6} defaultValue={s.custom_instructions} maxLength={4000} /></Field>
                <Field label="Objetivos comerciales"><Textarea name="sales_goals" rows={2} defaultValue={s.sales_goals} maxLength={1500} /></Field>
                <div className="grid gap-4 md:grid-cols-3">
                  <Field label="Política de devoluciones"><Textarea name="return_policy" rows={4} defaultValue={s.return_policy} /></Field>
                  <Field label="Política de envíos"><Textarea name="shipping_policy" rows={4} defaultValue={s.shipping_policy} /></Field>
                  <Field label="Formas de pago"><Textarea name="payment_methods" rows={4} defaultValue={s.payment_methods} /></Field>
                </div>
              </div>
            </Section>
            <Section title="Horario" description="Fuera de horario la IA lo indica al cliente si hace falta una persona. Formato: 09:30-14:00, 17:00-20:30. Vacío = cerrado.">
              <div className="grid gap-2">
                {DAYS.map(([k, l]) => (
                  <div key={k} className="grid grid-cols-[100px_1fr] items-center gap-3">
                    <label htmlFor={`h_${k}`} className="text-[13px] text-ink-2">{l}</label>
                    <Input id={`h_${k}`} name={`h_${k}`} defaultValue={(hours[k] ?? []).map((r) => r.join("-")).join(", ")} placeholder="Cerrado" className="max-w-xs" />
                  </div>
                ))}
                <Checkbox name="ai_outside_hours_only" defaultChecked={s.ai_outside_hours_only} label="En horario de tienda la IA sólo sugiere borradores (copiloto)" hint="Fuera de horario responde sola." />
                <Field label="Aviso fuera de horario"><Input name="after_hours_note" defaultValue={s.after_hours_note} placeholder="Ej.: Un compañero te responderá mañana a partir de las 9:30." /></Field>
              </div>
            </Section>
            <Section title="Autonomía" description="Qué puede hacer sola y cuándo debe pasar la conversación a una persona.">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Modo por defecto de nuevas conversaciones">
                  <Select name="default_mode" defaultValue={s.default_mode}><option value="auto">Automático: responde sola</option><option value="copilot">Copiloto: propone y una persona aprueba</option><option value="manual">Manual: sólo personas</option></Select>
                </Field>
                {salesEnabled() ? (
                  <>
                    <Field label="Nivel de autonomía">
                      <Select name="autonomy" defaultValue={s.autonomy}><option value="conservative">Conservadora: escala ante cualquier duda</option><option value="standard">Estándar</option><option value="high">Alta: cierra ventas completas</option></Select>
                    </Field>
                    <div className="md:col-span-2">
                      <Checkbox name="allow_payment_links" defaultChecked={s.allow_payment_links} label="Puede enviar enlaces de pago" hint="Siempre por el importe exacto calculado por el servidor." />
                      <Checkbox name="require_seller_confirmation" defaultChecked={s.require_seller_confirmation} label="Los pedidos creados por la IA requieren confirmación de un vendedor" />
                    </div>
                  </>
                ) : (
                  <>
                    {/* Chatbot sencillo: no vende; se conservan los valores guardados */}
                    <input type="hidden" name="autonomy" value={s.autonomy} />
                    {s.require_seller_confirmation && <input type="hidden" name="require_seller_confirmation" value="on" />}
                  </>
                )}
              </div>
              <div className="mt-5 grid gap-1">
                <p className="text-[12px] font-medium text-ink-2">Pasar a una persona cuando…</p>
                <Checkbox checked disabled readOnly label="El cliente lo pide" hint="Siempre activo." />
                <Checkbox checked disabled readOnly label={salesEnabled() ? "Pide un descuento mayor del autorizado" : "Quiere comprar, reservar o pide un presupuesto o descuento"} hint="Siempre activo." />
                <Checkbox name="on_complaint" defaultChecked={rules.on_complaint !== false} label="Hay una queja o incidencia" />
                <Checkbox name="on_angry" defaultChecked={rules.on_angry !== false} label="El cliente está enfadado" />
                <Checkbox name="on_return" defaultChecked={rules.on_return !== false} label="Solicita una devolución" />
                {salesEnabled() ? <Checkbox name="on_payment_issue" defaultChecked={rules.on_payment_issue !== false} label="Hay un problema con el pago" /> : rules.on_payment_issue !== false && <input type="hidden" name="on_payment_issue" value="on" />}
                <Checkbox name="on_missing_info" defaultChecked={rules.on_missing_info !== false} label="Falta información para responder con seguridad" />
                {salesEnabled() && <Field label="…o el pedido supera (€)" className="mt-2 max-w-48" hint="Vacío = sin límite."><Input name="handoff_above" inputMode="decimal" defaultValue={rules.order_total_above_cents ? String(Number(rules.order_total_above_cents) / 100) : ""} /></Field>}
              </div>
            </Section>
            <Section title="Modelo y rendimiento" description="Proveedor intercambiable. Las claves se guardan cifradas en Ajustes → Integraciones.">
              <div className="mb-4 grid gap-3">
                <Checkbox name="direct_answers" defaultChecked={s.direct_answers ?? true} label="Responder sin IA cuando no hace falta (coste cero)" hint="Saludo inicial, horario, dirección y preguntas frecuentes de la base de conocimiento se contestan directamente desde tus datos." />
                <Checkbox name="routing_enabled" defaultChecked={s.routing_enabled ?? true} label="Elegir el modelo según la dificultad de cada mensaje (recomendado)" hint="Económico para saludos y preguntas frecuentes, intermedio para la conversación comercial y avanzado sólo para negociación, pedidos grandes o casos complejos. Si el intermedio da una respuesta con datos que no cuadran, se reintenta con el avanzado antes de pasar a una persona." />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Proveedor" hint={`Anthropic: ${anthropicKey ? "clave configurada" : "sin clave"} · OpenAI: ${openaiKey ? "clave configurada" : "sin clave"}`}>
                  <Select name="provider" defaultValue={s.provider}><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option></Select>
                </Field>
                <Field label="Modelo intermedio (conversación normal)" hint="Identificador exacto del proveedor. Es el único que se usa si desactivas la elección automática.">
                  <Input name="model" defaultValue={s.model} list="models" />
                  <datalist id="models">{Object.keys(LLM_PRICING).map((m) => <option key={m} value={m} />)}</datalist>
                </Field>
                <Field label="Modelo económico" hint={`Vacío = ${DEFAULT_MODELS[s.provider as "anthropic" | "openai"].economy}`}>
                  <Input name="model_economy" defaultValue={s.model_economy ?? ""} list="models" placeholder={DEFAULT_MODELS[s.provider as "anthropic" | "openai"].economy} />
                </Field>
                <Field label="Modelo avanzado" hint={`Vacío = ${DEFAULT_MODELS[s.provider as "anthropic" | "openai"].advanced}`}>
                  <Input name="model_advanced" defaultValue={s.model_advanced ?? ""} list="models" placeholder={DEFAULT_MODELS[s.provider as "anthropic" | "openai"].advanced} />
                </Field>
                <Field label="Saludo inicial sin IA (opcional)" hint="Vacío = saludo estándar con el nombre del asistente y de la tienda. Siempre debe presentarse como asistente virtual.">
                  <Input name="greeting_message" defaultValue={s.greeting_message ?? ""} maxLength={400} />
                </Field>
                <Field label="Esfuerzo de razonamiento" hint="Más esfuerzo = respuestas más elaboradas, más lentas y caras.">
                  <Select name="effort" defaultValue={s.effort}><option value="low">Bajo (recomendado en chat)</option><option value="medium">Medio</option><option value="high">Alto</option></Select>
                </Field>
                <Field label="Esperar mensajes seguidos (segundos)" hint="Agrupa ráfagas del cliente en una sola respuesta.">
                  <Input name="aggregation_window_seconds" type="number" min={2} max={60} defaultValue={s.aggregation_window_seconds} />
                </Field>
                <Field label="Longitud máxima por mensaje (caracteres)" hint="Los textos largos se dividen en varios mensajes.">
                  <Input name="max_reply_chars" type="number" min={200} max={2000} defaultValue={s.max_reply_chars} />
                </Field>
              </div>
            </Section>
            {editable && <div className="sticky bottom-0 -mx-1 border-t border-line bg-bg/95 px-1 py-3 backdrop-blur"><SubmitButton>Guardar cambios</SubmitButton></div>}
          </fieldset>
        </ActionForm>
      </Page>
    </>
  );
}
