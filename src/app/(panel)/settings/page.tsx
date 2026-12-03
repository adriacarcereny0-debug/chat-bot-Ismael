import { requirePage } from "@/server/auth";
import { db } from "@/lib/db";
import { Checkbox, Field, Input, Page, Section, Select, Textarea } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { saveGeneral } from "@/server/actions/settings";

export const metadata = { title: "Ajustes" };
const TZ = ["Europe/Madrid", "Atlantic/Canary", "Europe/Lisbon", "Europe/London", "Europe/Paris", "America/Mexico_City", "America/Bogota", "America/Lima", "America/Santiago", "America/Argentina/Buenos_Aires", "America/New_York"];

export default async function GeneralSettingsPage() {
  const ctx = await requirePage("admin");
  const [o] = await db()`select * from organizations where id = ${ctx.orgId}`;
  return (
    <>
      <SettingsHeader active="/settings" />
      <Page>
        <ActionForm action={saveGeneral} className="max-w-5xl">
          <Section title="Empresa" description="Aparece en facturas y en las respuestas del asistente.">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Nombre comercial"><Input name="name" defaultValue={o.name} required /></Field>
              <Field label="Razón social"><Input name="legal_name" defaultValue={o.legal_name ?? ""} /></Field>
              <Field label="NIF / CIF"><Input name="tax_id" defaultValue={o.tax_id ?? ""} /></Field>
              <Field label="Domicilio fiscal"><Input name="address" defaultValue={o.address ?? ""} /></Field>
            </div>
          </Section>
          <Section title="Tienda" description="La IA usa estos datos cuando el cliente pregunta dónde estáis o cuándo abrís.">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Dirección de la tienda"><Input name="store_address" defaultValue={o.store_address ?? ""} /></Field>
              <Field label="Horario (texto para clientes)" hint="Si lo dejas vacío se usa el horario del asistente."><Textarea name="store_hours_text" rows={2} defaultValue={o.store_hours_text ?? ""} /></Field>
              <Field label="Zona horaria"><Select name="timezone" defaultValue={o.timezone}>{[...new Set([o.timezone, ...TZ])].map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
              <Field label="Moneda"><Select name="currency" defaultValue={o.currency}>{["EUR", "USD", "GBP", "MXN", "COP", "ARS", "CLP", "PEN"].map((c) => <option key={c}>{c}</option>)}</Select></Field>
            </div>
          </Section>
          <Section title="Control de costes y seguridad">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Presupuesto mensual de IA (USD)" hint="Los proveedores de IA facturan en dólares. Al alcanzarlo, la IA deja de responder y las conversaciones pasan al equipo."><Input name="ai_monthly_budget" inputMode="decimal" defaultValue={(o.ai_monthly_budget_cents / 100).toString()} /></Field>
              <Field label="Conservar conversaciones (días)" hint="Pasado este plazo se borra el contenido de los mensajes y sus archivos."><Input name="retention_days" type="number" min={30} max={3650} defaultValue={o.retention_days} /></Field>
              <div className="md:col-span-2"><Checkbox name="require_2fa" defaultChecked={o.require_2fa} label="Exigir verificación en dos pasos a todo el equipo" hint="Quien no la tenga activada deberá configurarla al entrar." /></div>
            </div>
          </Section>
          <div className="sticky bottom-0 border-t border-line bg-bg/95 py-3 backdrop-blur"><SubmitButton>Guardar</SubmitButton></div>
        </ActionForm>
      </Page>
    </>
  );
}
