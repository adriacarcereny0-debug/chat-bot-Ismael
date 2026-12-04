import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Checkbox, Field, Input, Notice, Page, Section, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { emergencyStop, resumeAi, saveBudgets, saveTestMode } from "@/server/actions/safety";
import { dailyAiSpendCents, monthlyAiSpendCents } from "@/server/usage";
import { platformAiEnabled } from "@/server/send-gate";
import { dateTime } from "@/lib/format";
import { salesEnabled } from "@/lib/env";

export const metadata = { title: "Seguridad comercial" };

export default async function SafetyPage() {
  const ctx = await requirePage("manager");
  const sql = db();
  const [o] = await sql`select o.ai_enabled, o.ai_disabled_at, o.test_mode, o.test_numbers, o.ai_daily_budget_cents, o.ai_monthly_budget_cents, o.timezone,
      (select email from auth.users u where u.id = o.ai_disabled_by) as disabled_by
    from organizations o where o.id = ${ctx.orgId}`;
  const [day, month, platform] = await Promise.all([dailyAiSpendCents(ctx.orgId, o.timezone), monthlyAiSpendCents(ctx.orgId), platformAiEnabled()]);
  const [pending] = await sql`select count(*)::int as n from conversations where org_id = ${ctx.orgId} and status = 'open' and mode = 'manual' and handoff_reason = 'ai_disabled'`;
  const held = await sql`select m.created_at, m.status, m.sender, m.error, left(coalesce(m.body, ''), 80) as body, coalesce(cu.name, cu.profile_name, '+' || cu.wa_id) as customer
    from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id
    where m.org_id = ${ctx.orgId} and not c.is_sandbox and m.direction = 'out' and m.status in ('cancelled', 'simulated') and m.created_at > now() - interval '7 days'
    order by m.created_at desc limit 15`;
  const admin = can(ctx, "admin");
  const usd = (c: number) => `${(c / 100).toFixed(2)} $`;

  return (
    <>
      <SettingsHeader active="/settings/safety" />
      <Page className="max-w-5xl">
        <Section title="Parada de emergencia" description="Detiene al instante la IA y todos los mensajes automáticos (respuestas, seguimientos, recordatorios). Lo que ya estaba en cola se cancela antes de salir. Tu equipo puede seguir respondiendo desde el panel y desde el móvil.">
          {!platform && <div className="mb-3"><Notice tone="danger">La plataforma tiene una parada global activa. Ninguna empresa envía mensajes automáticos hasta que el administrador de la plataforma la levante.</Notice></div>}
          {o.ai_enabled ? (
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone="accent">IA activa</Badge>
              <ActionForm action={emergencyStop}>
                <ConfirmSubmit size="md" message="¿Detener la IA y todos los envíos automáticos ahora? Las conversaciones pasarán al equipo hasta que la reactives.">Detener la IA ahora</ConfirmSubmit>
              </ActionForm>
            </div>
          ) : (
            <div className="grid gap-3">
              <Notice tone="danger" title="IA detenida">
                Desde {o.ai_disabled_at ? dateTime(o.ai_disabled_at, o.timezone) : "—"}{o.disabled_by ? ` por ${o.disabled_by}` : ""}. {pending.n} conversación(es) abiertas pasaron al equipo por la parada.
              </Notice>
              {admin ? (
                <ActionForm action={resumeAi} className="grid gap-3">
                  <Checkbox name="return_conversations" label="Devolver al asistente las conversaciones que pasaron al equipo por la parada" hint="Si no lo marcas, seguirán en manual hasta que alguien las devuelva desde la bandeja." />
                  <div><SubmitButton>Reactivar la IA</SubmitButton></div>
                </ActionForm>
              ) : <p className="text-[13px] text-ink-2">Sólo un administrador puede reactivarla.</p>}
            </div>
          )}
        </Section>

        <Section title="Modo prueba" description="La IA trabaja con normalidad pero sólo envía mensajes de verdad a los números de prueba. Al resto de clientes no les llega nada: verás las respuestas marcadas como «simulado» en la bandeja. Las empresas nuevas empiezan en modo prueba.">
          {admin ? (
            <ActionForm action={saveTestMode} className="grid gap-4">
              <Checkbox name="test_mode" defaultChecked={o.test_mode} label="Modo prueba activo (no enviar a clientes reales)" />
              <Field label="Números de prueba" hint="Uno por línea, en formato internacional sin «+» (p. ej. 34600111222). A estos números sí se envía.">
                <Textarea name="test_numbers" rows={3} defaultValue={(o.test_numbers ?? []).join("\n")} />
              </Field>
              <div><SubmitButton>Guardar</SubmitButton></div>
            </ActionForm>
          ) : <p className="text-[13px]">{o.test_mode ? "Modo prueba activo." : "Respuestas reales activas."}</p>}
        </Section>

        <Section title="Límites de gasto de IA" description="En dólares, que es como facturan los proveedores de IA. Al 80 % recibes un aviso; al alcanzar un límite la IA deja de responder y las conversaciones pasan al equipo (nunca se queda un cliente sin atender en silencio).">
          <p className="mb-3 text-[13px] text-ink-2">Hoy: <span className="tabular">{usd(day)}</span> de {usd(o.ai_daily_budget_cents)} · Este mes: <span className="tabular">{usd(month)}</span> de {usd(o.ai_monthly_budget_cents)}</p>
          {admin && (
            <ActionForm action={saveBudgets} className="grid gap-4 md:grid-cols-2">
              <Field label="Límite diario (USD)"><Input name="ai_daily_budget" inputMode="decimal" defaultValue={(o.ai_daily_budget_cents / 100).toString()} /></Field>
              <Field label="Límite mensual (USD)"><Input name="ai_monthly_budget" inputMode="decimal" defaultValue={(o.ai_monthly_budget_cents / 100).toString()} /></Field>
              <div className="md:col-span-2"><SubmitButton>Guardar límites</SubmitButton></div>
            </ActionForm>
          )}
        </Section>

        <Section title="Mensajes retenidos (últimos 7 días)" description="Mensajes automáticos que no salieron: simulados por el modo prueba o cancelados por la puerta de envío (baja del cliente, intervención humana, parada de emergencia…).">
          {held.length === 0 ? <p className="text-[13px] text-ink-3">Ninguno.</p> : (
            <Table>
              <thead><tr><Th>Fecha</Th><Th>Cliente</Th><Th>Estado</Th><Th>Mensaje</Th></tr></thead>
              <tbody>
                {held.map((m, i) => (
                  <tr key={i}>
                    <Td className="whitespace-nowrap tabular">{dateTime(m.created_at, o.timezone)}</Td>
                    <Td>{m.customer}</Td>
                    <Td><Badge tone={m.status === "simulated" ? "warn" : "neutral"}>{m.status === "simulated" ? "Simulado" : "Cancelado"}</Badge>{m.error && <p className="text-[12px] text-ink-3">{m.error}</p>}</Td>
                    <Td className="text-ink-2">{m.body}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>

        <Section title="Protecciones siempre activas">
          <ul className="grid list-disc gap-1 pl-4 text-[13px] text-ink-2">
            <li>Antes de enviar cada mensaje automático se vuelve a comprobar: baja del cliente, intervención humana, pausa, parada de emergencia y modo prueba.</li>
            <li>Si un vendedor escribe (desde el panel o desde el móvil), lo que la IA tuviera preparado se descarta.</li>
            <li>Los precios, descuentos y totales que escribe la IA se contrastan con la base de datos; si no cuadran, el mensaje no sale y la conversación pasa al equipo.</li>
            {salesEnabled() && <li>Los descuentos sólo se aplican dentro de los márgenes configurados en Negociación; por encima, se pide aprobación.</li>}
            {salesEnabled() && <li>Un presupuesto genera como mucho un pedido, aunque se confirme varias veces a la vez.</li>}
            <li>Cada mensaje entrante se procesa una sola vez y cada respuesta tiene una clave única: no se envían duplicados aunque Meta repita la notificación o el servidor se reinicie.</li>
            <li>Tras una caída, los trabajos pendientes se reanudan solos; los envíos con resultado incierto no se repiten para no duplicar.</li>
          </ul>
        </Section>
      </Page>
    </>
  );
}
