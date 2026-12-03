import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requirePage } from "@/server/auth";
import { Badge, Checkbox, Field, Input, Notice, Page, Section, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { EmbeddedSignup } from "@/components/settings/embedded-signup";
import { connectManual, whatsappOp } from "@/server/actions/whatsapp";
import { relTime } from "@/lib/format";

export const metadata = { title: "WhatsApp" };
const STATUS: Record<string, { label: string; tone: "accent" | "warn" | "danger" | "neutral" }> = {
  connected: { label: "Conectado", tone: "accent" }, pending: { label: "Pendiente", tone: "warn" }, error: { label: "Error", tone: "danger" },
  disconnected: { label: "Desconectado", tone: "neutral" }, offboarded: { label: "Baja en Meta", tone: "danger" },
};
const QUALITY: Record<string, string> = { GREEN: "Alta", YELLOW: "Media", RED: "Baja", UNKNOWN: "Sin datos" };

export default async function WhatsAppSettingsPage() {
  const ctx = await requirePage("admin");
  const sql = db();
  const e = env();
  const accounts = await sql`select * from whatsapp_accounts where org_id = ${ctx.orgId} order by created_at`;
  const templates = await sql`select name, language, category, status, synced_at from message_templates where org_id = ${ctx.orgId} order by status, name`;
  const webhookUrl = `${e.APP_URL}/api/webhooks/whatsapp`;
  const esReady = !!(e.NEXT_PUBLIC_META_APP_ID && e.NEXT_PUBLIC_META_ES_CONFIG_ID && e.META_APP_SECRET);
  return (
    <>
      <SettingsHeader active="/settings/whatsapp" />
      <Page className="max-w-5xl">
        {accounts.length > 0 && (
          <Section title="Números conectados">
            <div className="grid gap-3">
              {accounts.map((a) => (
                <div key={a.id} className="grid gap-3 rounded-lg border border-line p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[14px] font-medium tabular">{a.display_phone ?? a.phone_number_id}</p>
                    <Badge tone={STATUS[a.status]?.tone}>{STATUS[a.status]?.label ?? a.status}</Badge>
                    {a.coexistence && <Badge tone="info">Coexistencia con la app</Badge>}
                    <span className="text-[12.5px] text-ink-2">{a.verified_name}</span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] md:grid-cols-4">
                    <div><dt className="text-ink-3">Calidad</dt><dd>{QUALITY[a.quality_rating] ?? "—"}</dd></div>
                    <div><dt className="text-ink-3">Límite de mensajería</dt><dd>{a.messaging_limit ?? "—"}</dd></div>
                    <div><dt className="text-ink-3">WABA</dt><dd className="tabular">{a.waba_id}</dd></div>
                    <div><dt className="text-ink-3">Conectado</dt><dd>{a.connected_at ? relTime(a.connected_at) : "—"}</dd></div>
                  </dl>
                  {a.last_error && <Notice tone="danger">{a.last_error}</Notice>}
                  {a.status !== "disconnected" && (
                    <div className="flex flex-wrap gap-2">
                      <ActionForm action={whatsappOp}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="op" value="refresh" /><SubmitButton variant="secondary" size="sm" pendingText="Consultando…">Comprobar estado</SubmitButton></ActionForm>
                      <ActionForm action={whatsappOp}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="op" value="sync_templates" /><SubmitButton variant="secondary" size="sm" pendingText="Sincronizando…">Sincronizar plantillas</SubmitButton></ActionForm>
                      <ActionForm action={whatsappOp}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="op" value="disconnect" /><ConfirmSubmit variant="ghost" message="¿Desconectar este número? La IA dejará de responder y no se enviarán mensajes.">Desconectar</ConfirmSubmit></ActionForm>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        <Section title="Conectar con Meta" description="Registro oficial de Meta (WhatsApp Business Platform). Admite números nuevos y números que ya usas en la app WhatsApp Business (coexistencia).">
          {esReady ? (
            <EmbeddedSignup appId={e.NEXT_PUBLIC_META_APP_ID!} configId={e.NEXT_PUBLIC_META_ES_CONFIG_ID!} graphVersion={e.META_GRAPH_VERSION} />
          ) : (
            <Notice tone="warn" title="Registro insertado no disponible">
              La plataforma aún no tiene configurada la app de Meta (variables NEXT_PUBLIC_META_APP_ID, NEXT_PUBLIC_META_ES_CONFIG_ID y META_APP_SECRET). Mientras tanto puedes conectar el número manualmente con un token de usuario del sistema. Consulta docs/WHATSAPP_SETUP.md.
            </Notice>
          )}
        </Section>

        <Section title="Conexión manual" description="Para empresas que gestionan su propia app en Meta. Usa un token permanente de usuario del sistema con permisos whatsapp_business_messaging y whatsapp_business_management.">
          <ActionForm action={connectManual} resetOnSuccess className="grid gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="ID de la cuenta de WhatsApp Business (WABA)"><Input name="waba_id" inputMode="numeric" required /></Field>
              <Field label="ID del número de teléfono"><Input name="phone_number_id" inputMode="numeric" required /></Field>
            </div>
            <Field label="Token de acceso" hint="Se verifica contra Meta y se guarda cifrado. No se vuelve a mostrar."><Input name="token" type="password" autoComplete="off" required /></Field>
            <div className="grid gap-3 md:grid-cols-2">
              <Checkbox name="coexistence" label="El número también se usa en la app WhatsApp Business" />
              <Field label="PIN de dos pasos (sólo números nuevos)"><Input name="pin" inputMode="numeric" maxLength={6} /></Field>
            </div>
            <div><SubmitButton size="sm" pendingText="Verificando con Meta…">Verificar y conectar</SubmitButton></div>
          </ActionForm>
          <div className="mt-4 grid gap-1 text-[12.5px] text-ink-2">
            <p>Webhook de la app de Meta (campos <code className="font-mono">messages</code>, <code className="font-mono">smb_message_echoes</code>, <code className="font-mono">smb_app_state_sync</code>, <code className="font-mono">history</code>, <code className="font-mono">account_update</code>):</p>
            <code className="block rounded border border-line bg-subtle px-2 py-1.5 font-mono text-[12px] select-all">{webhookUrl}</code>
            {!e.META_WEBHOOK_VERIFY_TOKEN && <p className="text-warn">Falta META_WEBHOOK_VERIFY_TOKEN en el servidor: Meta no podrá verificar el webhook.</p>}
            {!e.META_APP_SECRET && <p className="text-warn">Falta META_APP_SECRET: sin él se rechazan todos los webhooks (no se puede verificar la firma).</p>}
          </div>
        </Section>

        <Section title="Plantillas" description="Necesarias para escribir fuera de la ventana de 24 h. Se crean y aprueban en el administrador de WhatsApp de Meta; aquí se sincronizan cada 6 horas.">
          {templates.length === 0 ? <p className="text-[13px] text-ink-3">Sin plantillas sincronizadas.</p> : (
            <Table>
              <thead><tr><Th>Nombre</Th><Th>Idioma</Th><Th>Categoría</Th><Th>Estado</Th></tr></thead>
              <tbody>
                {templates.map((t) => (
                  <tr key={`${t.name}-${t.language}`}>
                    <Td className="font-mono text-[12.5px]">{t.name}</Td><Td>{t.language}</Td><Td className="text-ink-2">{t.category}</Td>
                    <Td><Badge tone={t.status === "APPROVED" ? "accent" : t.status === "REJECTED" ? "danger" : "warn"}>{t.status}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
      </Page>
    </>
  );
}
