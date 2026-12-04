import { db } from "@/lib/db";
import { requirePage, can, currentUser } from "@/server/auth";
import { Notice, Page, Section, Select, Table, Td, Th, buttonClass } from "@/components/ui";
import { MfaEnroll } from "@/components/auth/mfa";
import { SettingsHeader } from "@/components/settings/header";
import { dateTime } from "@/lib/format";

export const metadata = { title: "Seguridad" };

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ enroll?: string; action?: string; p?: string }> }) {
  const ctx = await requirePage("viewer");
  const user = await currentUser();
  const sp = await searchParams;
  const admin = can(ctx, "admin");
  const sql = db();
  const page = Math.max(1, Number(sp.p) || 1);
  const actionFilter = sp.action && /^[a-z_.]+$/.test(sp.action) ? sp.action : null;
  const logs = admin
    ? await sql`select a.*, coalesce(p.full_name, p.email) as actor from audit_logs a left join profiles p on p.user_id = a.actor_id
        where a.org_id = ${ctx.orgId} ${actionFilter ? sql`and a.action like ${actionFilter.replace(/\.$/, "") + "%"}` : sql``}
        order by a.created_at desc limit 50 offset ${(page - 1) * 50}`
    : [];
  const actions = admin ? await sql`select distinct split_part(action, '.', 1) as a from audit_logs where org_id = ${ctx.orgId} order by 1` : [];
  return (
    <>
      <SettingsHeader active="/settings/security" tabs={admin} title={admin ? "Ajustes" : "Seguridad de la cuenta"} />
      <Page className="max-w-5xl">
        {sp.enroll === "required" && !user?.hasMfa && (
          <div className="mb-6"><Notice tone="warn" title="Verificación en dos pasos obligatoria">Tu empresa (o la plataforma) exige 2FA. Configúrala para continuar.</Notice></div>
        )}
        <Section title="Verificación en dos pasos" description="Código temporal con una app de autenticación (Google Authenticator, 1Password, Authy…).">
          <MfaEnroll required={(sp.enroll === "required" || ctx.org.require_2fa) && !user?.hasMfa} enabled={!!user?.hasMfa && !user?.dev} />
        </Section>
        {admin && (
          <Section title="Registro de auditoría" description="Acciones sensibles del equipo, la IA, la API y los webhooks: precios, descuentos, cobros, credenciales, permisos y datos personales.">
            <form className="mb-3 flex gap-2">
              <Select name="action" defaultValue={actionFilter ?? ""} className="w-56"><option value="">Todas las acciones</option>{actions.map((a) => <option key={a.a} value={a.a}>{a.a}</option>)}</Select>
              <button className={buttonClass("secondary")}>Filtrar</button>
            </form>
            {logs.length === 0 ? <p className="text-[13px] text-ink-3">Sin registros.</p> : (
              <Table>
                <thead><tr><Th>Cuándo</Th><Th>Quién</Th><Th>Acción</Th><Th>Detalle</Th></tr></thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <Td className="text-[12.5px] whitespace-nowrap text-ink-2 tabular">{dateTime(l.created_at, ctx.org.timezone)}</Td>
                      <Td className="text-[12.5px]">{l.actor ?? ({ ai: "Asistente IA", api: "API", webhook: "Webhook", system: "Sistema", user: "Usuario" } as Record<string, string>)[l.actor_type]}</Td>
                      <Td className="font-mono text-[12px]">{l.action}</Td>
                      <Td className="max-w-sm truncate font-mono text-[11.5px] text-ink-3" title={JSON.stringify(l.data)}>{l.data ? JSON.stringify(l.data) : ""}{l.ip ? ` · ${l.ip}` : ""}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <div className="mt-3 flex gap-2 text-[12.5px]">
              {page > 1 && <a className={buttonClass("secondary", "sm")} href={`?p=${page - 1}${actionFilter ? `&action=${actionFilter}` : ""}`}>Anterior</a>}
              {logs.length === 50 && <a className={buttonClass("secondary", "sm")} href={`?p=${page + 1}${actionFilter ? `&action=${actionFilter}` : ""}`}>Siguiente</a>}
            </div>
          </Section>
        )}
      </Page>
    </>
  );
}
