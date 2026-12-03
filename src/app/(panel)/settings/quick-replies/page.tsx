import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Empty, Field, Input, Page, Table, Td, Textarea, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { SettingsHeader } from "@/components/settings/header";
import { deleteQuickReply, saveQuickReply } from "@/server/actions/inbox";

export const metadata = { title: "Respuestas rápidas" };

export default async function QuickRepliesPage() {
  const ctx = await requirePage("agent");
  const rows = await db()`select * from quick_replies where org_id = ${ctx.orgId} order by shortcut`;
  const manager = can(ctx, "manager");
  return (
    <>
      <SettingsHeader active="/settings/quick-replies" tabs={can(ctx, "admin")} title={can(ctx, "admin") ? "Ajustes" : "Respuestas rápidas"} />
      <Page className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_360px]">
        {rows.length === 0 ? <Empty title="Sin respuestas rápidas">Escribe «/» en la bandeja para insertarlas.</Empty> : (
          <Table>
            <thead><tr><Th>Atajo</Th><Th>Texto</Th><Th className="w-0" /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <Td className="font-mono text-[12.5px]">/{r.shortcut}</Td>
                  <Td className="max-w-lg whitespace-pre-wrap text-ink-2">{r.body}</Td>
                  <Td>{manager && <ActionForm action={deleteQuickReply}><input type="hidden" name="id" value={r.id} /><ConfirmSubmit variant="ghost" message={`¿Eliminar /${r.shortcut}?`}>Eliminar</ConfirmSubmit></ActionForm>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <ActionForm action={saveQuickReply} resetOnSuccess className="grid content-start gap-2">
          <h2 className="text-[13.5px] font-semibold">Nueva o editar</h2>
          <Field label="Atajo" hint="Si ya existe, se sustituye el texto."><Input name="shortcut" placeholder="horario" required /></Field>
          <Field label="Texto"><Textarea name="body" rows={5} required /></Field>
          <div><SubmitButton size="sm">Guardar</SubmitButton></div>
        </ActionForm>
      </Page>
    </>
  );
}
