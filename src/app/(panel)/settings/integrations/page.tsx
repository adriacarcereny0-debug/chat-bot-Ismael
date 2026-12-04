import { db } from "@/lib/db";
import { env, salesEnabled } from "@/lib/env";
import { requirePage } from "@/server/auth";
import { Badge, Field, Input, Page, Section, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { apiKeyOp, deleteCredential, saveCredential } from "@/server/actions/settings";
import { relTime } from "@/lib/format";

export const metadata = { title: "Integraciones" };

const PROVIDERS = [
  { id: "anthropic", name: "Anthropic", use: "Modelo de lenguaje del asistente (recomendado).", placeholder: "sk-ant-…", platform: "ANTHROPIC_API_KEY" },
  { id: "openai", name: "OpenAI", use: "Transcripción de audios, búsqueda semántica y modelo alternativo.", placeholder: "sk-…", platform: "OPENAI_API_KEY" },
  { id: "stripe", name: "Stripe", use: "Enlaces de pago (Stripe Checkout) y confirmación automática del cobro.", placeholder: "sk_live_… o rk_live_…", platform: "STRIPE_SECRET_KEY" },
] as const;

/** Guía para el dueño de la tienda: cómo obtener cada clave sin conocimientos técnicos. */
const GUIDES: Record<string, { steps: string[]; cost: string }> = {
  anthropic: {
    steps: [
      "Entra en console.anthropic.com y crea una cuenta con el correo de la tienda.",
      "Menú «Settings» → «Billing»: añade una tarjeta y compra crédito (con 10–20 $ hay para empezar). Activa la recarga automática si no quieres que la IA se pare al agotarse.",
      "Menú «Settings» → «Limits»: pon un límite de gasto mensual como red de seguridad.",
      "Menú «API keys» → «Create Key», ponle de nombre «WhatsApp tienda» y pulsa «Create».",
      "Pulsa el botón de copiar (la clave empieza por sk-ant-). Sólo se muestra una vez.",
      "Pégala aquí abajo en «Clave API» y pulsa «Verificar y guardar». Si sale en verde, ya está.",
    ],
    cost: "Pagas a Anthropic directamente según el uso. Orientativo: unos 0,09 $ por conversación de venta; los saludos, horarios y preguntas frecuentes no gastan nada.",
  },
  openai: {
    steps: [
      "Entra en platform.openai.com y crea una cuenta.",
      "Menú «Settings» → «Billing»: añade una tarjeta y compra crédito (5–10 $ duran mucho: sólo se usa para audios y búsquedas).",
      "Menú «Settings» → «Limits»: pon un presupuesto mensual.",
      "Menú «API keys» → «Create new secret key», nombre «WhatsApp tienda» → «Create secret key».",
      "Copia la clave (empieza por sk-). Sólo se muestra una vez.",
      "Pégala aquí abajo y pulsa «Verificar y guardar».",
    ],
    cost: "Opcional pero recomendada: sin ella el asistente no entiende las notas de voz. Orientativo: 0,003 $ por minuto de audio.",
  },
  stripe: {
    steps: [
      "Entra en dashboard.stripe.com y crea la cuenta de la tienda (te pedirá los datos de la empresa y la cuenta bancaria para cobrar).",
      "Arriba a la derecha, «Developers» → «API keys»: copia la «Secret key» (sk_live_…). Para probar primero, activa «Test mode» y usa la sk_test_….",
      "Pégala aquí abajo en «Clave secreta».",
      "«Developers» → «Webhooks» → «Add endpoint»: pega la dirección que aparece debajo, marca los cuatro eventos indicados y guarda.",
      "En ese webhook, «Signing secret» → «Reveal»: copia el whsec_… y pégalo en «Secreto de firma del webhook». Pulsa «Verificar y guardar».",
    ],
    cost: "Stripe cobra su comisión por cada pago; el dinero va directo a la cuenta de la tienda.",
  },
};

export default async function IntegrationsPage() {
  const ctx = await requirePage("admin");
  const sql = db();
  const e = env();
  const creds = await sql`select provider, hint, updated_at from integration_credentials where org_id = ${ctx.orgId}`;
  const keys = await sql`select id, name, prefix, scopes, last_used_at, revoked_at, created_at from api_keys where org_id = ${ctx.orgId} order by revoked_at nulls first, created_at desc`;
  const platform: Record<string, boolean> = { anthropic: !!e.ANTHROPIC_API_KEY, openai: !!e.OPENAI_API_KEY, stripe: !!e.STRIPE_SECRET_KEY };
  return (
    <>
      <SettingsHeader active="/settings/integrations" />
      <Page className="max-w-5xl">
        {PROVIDERS.filter((p) => p.id !== "stripe" || salesEnabled()).map((p) => {
          const c = creds.find((x) => x.provider === p.id);
          return (
            <Section key={p.id} title={p.name} description={p.use}>
              <div className="grid gap-3">
                <p className="text-[13px]">
                  {c ? <><Badge tone="accent">Clave propia</Badge> <span className="text-ink-2">terminada en <span className="font-mono">{c.hint}</span> · actualizada {relTime(c.updated_at)}</span></>
                    : platform[p.id] ? <><Badge tone="info">Clave de la plataforma</Badge> <span className="text-ink-2">El consumo se factura a través de la plataforma.</span></>
                    : <><Badge tone="warn">Sin configurar</Badge> <span className="text-ink-2">{p.id === "anthropic" ? "La IA no puede responder." : p.id === "openai" ? "No se transcriben audios; búsqueda sólo por texto." : "No se pueden generar enlaces de pago."}</span></>}
                </p>
                {!c && (
                  <details className="rounded-md border border-line bg-subtle px-3 py-2 text-[13px]" open={!platform[p.id]}>
                    <summary className="cursor-pointer font-medium">Cómo conseguir la clave de {p.name} (paso a paso)</summary>
                    <ol className="mt-2 grid list-decimal gap-1 pl-5 text-ink-2">{GUIDES[p.id].steps.map((t, i) => <li key={i}>{t}</li>)}</ol>
                    <p className="mt-2 text-[12.5px] text-ink-3">{GUIDES[p.id].cost} La clave se guarda cifrada y nadie del equipo puede volver a verla; no la envíes nunca por WhatsApp ni por correo.</p>
                  </details>
                )}
                <ActionForm action={saveCredential} resetOnSuccess className="grid gap-2">
                  <input type="hidden" name="provider" value={p.id} />
                  <div className="grid gap-2 md:grid-cols-2">
                    <Field label={p.id === "stripe" ? "Clave secreta (o restringida)" : "Clave API"}><Input name="secret" type="password" autoComplete="off" placeholder={p.placeholder} required /></Field>
                    {p.id === "stripe" && <Field label="Secreto de firma del webhook" hint="whsec_…"><Input name="webhook_secret" type="password" autoComplete="off" /></Field>}
                  </div>
                  <div className="flex gap-2"><SubmitButton size="sm" variant="secondary" pendingText="Verificando…">{c ? "Sustituir clave" : "Verificar y guardar"}</SubmitButton></div>
                </ActionForm>
                {c && <ActionForm action={deleteCredential}><input type="hidden" name="provider" value={p.id} /><ConfirmSubmit variant="ghost" message={`¿Eliminar la clave de ${p.name}?`}>Eliminar clave</ConfirmSubmit></ActionForm>}
                {p.id === "stripe" && (
                  <div className="grid gap-1 text-[12.5px] text-ink-2">
                    <p>Si usas tu propia cuenta de Stripe, crea en Stripe un webhook con los eventos <code className="font-mono">checkout.session.completed</code>, <code className="font-mono">checkout.session.async_payment_succeeded</code>, <code className="font-mono">checkout.session.async_payment_failed</code> y <code className="font-mono">checkout.session.expired</code> apuntando a:</p>
                    <code className="block rounded border border-line bg-subtle px-2 py-1.5 font-mono text-[12px] select-all">{`${e.APP_URL}/api/webhooks/stripe/${ctx.orgId}`}</code>
                    <p>Sin el secreto de firma, los pagos no se confirmarán automáticamente.</p>
                  </div>
                )}
              </div>
            </Section>
          );
        })}
        <Section title="API del catálogo" description="Sincroniza productos, precios y stock desde tu ERP o tienda online. Autenticación: cabecera Authorization: Bearer <clave>.">
          <div className="grid gap-4">
            <code className="block rounded border border-line bg-subtle px-2 py-1.5 font-mono text-[12px]">GET/POST {e.APP_URL}/api/v1/products</code>
            {keys.length > 0 && (
              <Table>
                <thead><tr><Th>Nombre</Th><Th>Clave</Th><Th>Último uso</Th><Th className="w-0" /></tr></thead>
                <tbody>
                  {keys.map((k) => (
                    <tr key={k.id} className={k.revoked_at ? "text-ink-3" : ""}>
                      <Td>{k.name}{k.revoked_at && <Badge className="ml-2">Revocada</Badge>}</Td>
                      <Td className="font-mono text-[12px]">{k.prefix}…</Td>
                      <Td className="text-[12.5px]">{k.last_used_at ? relTime(k.last_used_at) : "Nunca"}</Td>
                      <Td>{!k.revoked_at && <ActionForm action={apiKeyOp}><input type="hidden" name="op" value="revoke" /><input type="hidden" name="id" value={k.id} /><ConfirmSubmit variant="ghost" message="¿Revocar esta clave? Las integraciones que la usen dejarán de funcionar.">Revocar</ConfirmSubmit></ActionForm>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <ActionForm action={apiKeyOp} resetOnSuccess className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="op" value="create" />
              <Field label="Nombre de la nueva clave"><Input name="name" placeholder="ERP almacén" className="w-64" required /></Field>
              <SubmitButton size="sm" variant="secondary">Crear clave</SubmitButton>
            </ActionForm>
          </div>
        </Section>
      </Page>
    </>
  );
}
