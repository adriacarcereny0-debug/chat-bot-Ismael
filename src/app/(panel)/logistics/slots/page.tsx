import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Checkbox, Empty, Field, Input, Page, Select, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { LogisticsHeader } from "@/components/logistics/header";
import { generateSlots, slotOp } from "@/server/actions/logistics";

export const metadata = { title: "Franjas de reparto" };

const DAYS: [string, string][] = [["mon", "L"], ["tue", "M"], ["wed", "X"], ["thu", "J"], ["fri", "V"], ["sat", "S"], ["sun", "D"]];

export default async function SlotsPage() {
  const ctx = await requirePage("viewer");
  const sql = db();
  const zones = await sql`select id, name from shipping_zones where org_id = ${ctx.orgId} order by sort, name`;
  const slots = await sql`select s.*, to_char(s.date, 'YYYY-MM-DD') as day, to_char(s.start_time, 'HH24:MI') as st, to_char(s.end_time, 'HH24:MI') as et, z.name as zone
    from delivery_slots s left join shipping_zones z on z.id = s.zone_id
    where s.org_id = ${ctx.orgId} and s.date >= current_date and s.date < current_date + 45 order by s.date, s.start_time, z.name limit 400`;
  const editable = can(ctx, "manager");
  const today = new Date().toISOString().slice(0, 10);
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const byDay = new Map<string, typeof slots>();
  for (const s of slots) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s] as never);
  return (
    <>
      <LogisticsHeader active="/logistics/slots" />
      <Page className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {slots.length === 0 ? (
            <Empty title="Sin franjas en las próximas semanas">Sin franjas, la IA informa del plazo de la zona pero no puede reservar un día concreto.</Empty>
          ) : (
            <Table>
              <thead><tr><Th>Día</Th><Th>Franja</Th><Th>Zona</Th><Th className="text-right">Reservadas</Th><Th className="text-right">Capacidad</Th><Th className="w-0" /></tr></thead>
              <tbody>
                {[...byDay.entries()].flatMap(([day, rows]) => rows.map((s, i) => (
                  <tr key={s.id} className={i === 0 ? "border-t border-line-strong" : ""}>
                    <Td className="whitespace-nowrap first-letter:uppercase">{i === 0 ? new Date(`${day}T12:00:00`).toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short" }) : ""}</Td>
                    <Td className="tabular">{s.st}–{s.et}</Td>
                    <Td className="text-ink-2">{s.zone ?? "Todas"}</Td>
                    <Td className={`text-right tabular ${s.booked >= s.capacity ? "text-danger" : ""}`}>{s.booked}</Td>
                    <Td className="text-right">
                      {editable ? (
                        <ActionForm action={slotOp} className="flex justify-end gap-1"><input type="hidden" name="id" value={s.id} /><input type="hidden" name="op" value="capacity" />
                          <Input name="capacity" type="number" min={s.booked} defaultValue={s.capacity} className="w-16 text-right" aria-label="Capacidad" />
                          <SubmitButton variant="ghost" size="sm" pendingText="…">OK</SubmitButton>
                        </ActionForm>
                      ) : <span className="tabular">{s.capacity}</span>}
                    </Td>
                    <Td>{editable && s.booked === 0 && <ActionForm action={slotOp}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="op" value="delete" /><ConfirmSubmit variant="ghost" message="¿Eliminar esta franja?">Quitar</ConfirmSubmit></ActionForm>}</Td>
                  </tr>
                )))}
              </tbody>
            </Table>
          )}
        </div>
        {editable && (
          <ActionForm action={generateSlots} className="grid content-start gap-3">
            <h2 className="text-[13.5px] font-semibold">Crear franjas</h2>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Desde"><Input type="date" name="from" defaultValue={today} required /></Field>
              <Field label="Hasta"><Input type="date" name="to" defaultValue={in30} required /></Field>
            </div>
            <Field group label="Días de reparto">
              <div className="flex gap-3">{DAYS.map(([k, l]) => <Checkbox key={k} name="days" value={k} defaultChecked={!["sat", "sun"].includes(k)} label={l} />)}</div>
            </Field>
            <Field label="Franjas horarias" hint="Separadas por comas: 09:00-14:00, 16:00-20:00"><Input name="windows" defaultValue="09:00-14:00, 16:00-20:00" required /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Entregas por franja"><Input type="number" name="capacity" min={1} defaultValue={4} required /></Field>
              <Field label="Zona"><Select name="zone_id" defaultValue=""><option value="">Todas</option>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</Select></Field>
            </div>
            <div><SubmitButton size="sm">Crear franjas</SubmitButton></div>
            <p className="text-[12px] text-ink-3">No se duplican franjas existentes. Las reservas se hacen de forma atómica: nunca se supera la capacidad.</p>
          </ActionForm>
        )}
      </Page>
    </>
  );
}
