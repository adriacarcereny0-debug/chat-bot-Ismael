import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Badge, Field, Input, Page, Select, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { inviteMember, revokeInvitation, updateMember } from "@/server/actions/settings";
import { relTime } from "@/lib/format";

export const metadata = { title: "Equipo" };
const ROLE: Record<string, string> = { owner: "Propietario", admin: "Administrador", manager: "Responsable", agent: "Agente", viewer: "Solo lectura" };
const RANK: Record<string, number> = { owner: 5, admin: 4, manager: 3, agent: 2, viewer: 1 };

export default async function TeamPage() {
  const ctx = await requirePage("admin");
  const sql = db();
  const members = await sql`select m.user_id, m.role, m.active, m.created_at, p.email, p.full_name,
      (select count(*)::int from conversations c where c.assigned_to = m.user_id and c.org_id = m.org_id and c.status = 'open') as open_convs
    from memberships m left join profiles p on p.user_id = m.user_id where m.org_id = ${ctx.orgId} order by m.active desc, m.created_at`;
  const invites = await sql`select * from invitations where org_id = ${ctx.orgId} and accepted_at is null order by created_at desc`;
  const assignable = Object.keys(ROLE).filter((r) => r !== "owner" && RANK[r] < RANK[ctx.role]);
  return (
    <>
      <SettingsHeader active="/settings/team" />
      <Page className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 content-start gap-6">
          <Table>
            <thead><tr><Th>Persona</Th><Th>Rol</Th><Th className="text-right">Conversaciones</Th><Th className="w-0" /></tr></thead>
            <tbody>
              {members.map((m) => {
                const editable = m.user_id !== ctx.user.id && RANK[m.role] < RANK[ctx.role];
                return (
                  <tr key={m.user_id} className={m.active ? "" : "text-ink-3"}>
                    <Td><p className="font-medium">{m.full_name ?? m.email}{m.user_id === ctx.user.id && <span className="font-normal text-ink-3"> · tú</span>}</p><p className="text-[12px] text-ink-3">{m.email} · desde {relTime(m.created_at)}</p></Td>
                    <Td>
                      {editable && m.active ? (
                        <ActionForm action={updateMember} className="flex gap-1">
                          <input type="hidden" name="user_id" value={m.user_id} /><input type="hidden" name="op" value="role" />
                          <Select name="role" defaultValue={m.role} className="w-40" aria-label="Rol">{assignable.map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</Select>
                          <SubmitButton variant="ghost" size="sm" pendingText="…">Cambiar</SubmitButton>
                        </ActionForm>
                      ) : <span>{ROLE[m.role]}{!m.active && <Badge className="ml-2">Sin acceso</Badge>}</span>}
                    </Td>
                    <Td className="text-right tabular">{m.open_convs}</Td>
                    <Td>
                      {editable && (
                        <ActionForm action={updateMember}>
                          <input type="hidden" name="user_id" value={m.user_id} /><input type="hidden" name="op" value={m.active ? "deactivate" : "activate"} />
                          {m.active ? <ConfirmSubmit variant="ghost" message="¿Retirar el acceso? Sus conversaciones quedarán sin asignar.">Retirar acceso</ConfirmSubmit> : <SubmitButton variant="ghost" size="sm">Restaurar</SubmitButton>}
                        </ActionForm>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {invites.length > 0 && (
            <section className="grid gap-2">
              <h2 className="text-[13.5px] font-semibold">Invitaciones pendientes</h2>
              <Table>
                <tbody>
                  {invites.map((i) => (
                    <tr key={i.id}>
                      <Td>{i.email}</Td><Td className="text-ink-2">{ROLE[i.role]}</Td>
                      <Td className="text-[12.5px] text-ink-3">{new Date(i.expires_at) < new Date() ? "Caducada" : `Caduca ${relTime(i.expires_at)}`}</Td>
                      <Td className="w-0"><ActionForm action={revokeInvitation}><input type="hidden" name="id" value={i.id} /><SubmitButton variant="ghost" size="sm">Anular</SubmitButton></ActionForm></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </section>
          )}
        </div>
        <aside className="grid content-start gap-4">
          <ActionForm action={inviteMember} resetOnSuccess className="grid gap-2">
            <h2 className="text-[13.5px] font-semibold">Invitar</h2>
            <Field label="Correo"><Input name="email" type="email" required /></Field>
            <Field label="Rol"><Select name="role" defaultValue="agent">{assignable.map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</Select></Field>
            <div><SubmitButton size="sm">Crear invitación</SubmitButton></div>
          </ActionForm>
          <dl className="grid gap-1.5 text-[12.5px] text-ink-2">
            <div><dt className="inline font-medium text-ink">Administrador:</dt> <dd className="inline">todo salvo transferir la empresa.</dd></div>
            <div><dt className="inline font-medium text-ink">Responsable:</dt> <dd className="inline">catálogo, precios mínimos, descuentos, cobros manuales, automatizaciones.</dd></div>
            <div><dt className="inline font-medium text-ink">Agente:</dt> <dd className="inline">bandeja, clientes, presupuestos y pedidos.</dd></div>
            <div><dt className="inline font-medium text-ink">Solo lectura:</dt> <dd className="inline">consulta sin cambios.</dd></div>
          </dl>
        </aside>
      </Page>
    </>
  );
}
