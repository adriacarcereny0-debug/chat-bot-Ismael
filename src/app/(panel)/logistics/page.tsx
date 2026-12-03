import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Empty, Field, Input, Page, Select, Table, Td, Th, buttonClass } from "@/components/ui";
import { ActionForm, ConfirmSubmit } from "@/components/ui/client";
import { LogisticsHeader } from "@/components/logistics/header";
import { ZoneForm } from "@/components/logistics/zone-form";
import { deleteZone } from "@/server/actions/logistics";
import { quoteShipping, type ShippingZone } from "@/domain/logistics/shipping";
import { formatMoney } from "@/lib/format";

export const metadata = { title: "Entregas" };

export default async function LogisticsPage({ searchParams }: { searchParams: Promise<{ edit?: string; cp?: string; type?: string; floor?: string; elev?: string; amount?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const zones = (await db()`select * from shipping_zones where org_id = ${ctx.orgId} order by sort, name`) as unknown as ShippingZone[];
  const m = (c: number | null) => (c == null ? "—" : formatMoney(c, ctx.org.currency));
  const editable = can(ctx, "manager");
  const editing = sp.edit ? zones.find((z) => z.id === sp.edit) : undefined;
  const sim = sp.cp
    ? quoteShipping(
        {
          postalCode: sp.cp,
          deliveryType: sp.type === "upstairs" ? "upstairs" : sp.type === "pickup" ? "pickup" : "street",
          floor: sp.floor ? Number(sp.floor) : null,
          hasElevator: sp.elev === "yes" ? true : sp.elev === "no" ? false : null,
          subtotalCents: Math.round(Number((sp.amount ?? "0").replace(",", ".")) * 100) || 0,
          lines: [{ quantity: 1, unitPriceCents: Math.round(Number((sp.amount ?? "0").replace(",", ".")) * 100) || 0, productShippingCents: null, assemblyAvailable: true, assemblyCostCents: null, wantsAssembly: false }],
        },
        zones.filter((z) => z.active),
      )
    : null;
  return (
    <>
      <LogisticsHeader active="/logistics" />
      <Page className="grid gap-8">
        {zones.length === 0 ? (
          <Empty title="Sin zonas de reparto">Mientras no haya zonas, la IA no puede calcular portes ni confirmar envíos y derivará esas preguntas al equipo.</Empty>
        ) : (
          <Table>
            <thead><tr><Th>Zona</Th><Th className="text-right">Portes</Th><Th className="text-right">Gratis desde</Th><Th className="text-right">Subida</Th><Th className="text-right">Montaje</Th><Th>Plazo</Th><Th className="w-0" /></tr></thead>
            <tbody>
              {zones.map((z) => (
                <tr key={z.id} className={z.active ? "" : "text-ink-3"}>
                  <Td><Link href={`/logistics?edit=${z.id}`} className="font-medium hover:underline">{z.name}</Link> {!z.active && <Badge>Inactiva</Badge>}<p className="max-w-md truncate text-[12px] text-ink-3">{z.postal_codes.join(", ")}</p></Td>
                  <Td className="text-right tabular">{m(z.base_cost_cents)}{z.per_extra_item_cents ? <span className="text-ink-3"> +{m(z.per_extra_item_cents)}/ud</span> : ""}</Td>
                  <Td className="text-right tabular">{m(z.free_above_cents)}</Td>
                  <Td className="text-right tabular">{m(z.upstairs_cost_cents)}{z.per_floor_no_elevator_cents ? <span className="text-ink-3"> +{m(z.per_floor_no_elevator_cents)}/piso</span> : ""}</Td>
                  <Td className="text-right tabular">{m(z.assembly_base_cents)}</Td>
                  <Td className="text-ink-2 tabular">{z.lead_days_min}–{z.lead_days_max} días</Td>
                  <Td>{editable && <ActionForm action={deleteZone}><input type="hidden" name="id" value={z.id} /><ConfirmSubmit variant="ghost" message={`¿Eliminar la zona ${z.name}?`}>Eliminar</ConfirmSubmit></ActionForm>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_360px]">
          {editable && (
            <section className="grid content-start gap-3">
              <h2 className="text-[13.5px] font-semibold">{editing ? `Editar «${editing.name}»` : "Nueva zona"}</h2>
              {editing && <Link href="/logistics" className="text-[12.5px] text-accent hover:underline">Cancelar edición</Link>}
              <ZoneForm key={editing?.id ?? "new"} zone={editing as never} />
            </section>
          )}
          <section className="grid content-start gap-3">
            <h2 className="text-[13.5px] font-semibold">Simular un envío</h2>
            <p className="text-[12.5px] text-ink-2">Exactamente el cálculo que usará la IA en un presupuesto.</p>
            <form className="grid gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Código postal"><Input name="cp" defaultValue={sp.cp ?? ""} required /></Field>
                <Field label="Importe (€)"><Input name="amount" inputMode="decimal" defaultValue={sp.amount ?? ""} /></Field>
                <Field label="Entrega"><Select name="type" defaultValue={sp.type ?? "street"}><option value="street">A pie de calle</option><option value="upstairs">Subida a domicilio</option><option value="pickup">Recogida</option></Select></Field>
                <Field label="Piso"><Input name="floor" type="number" min={0} defaultValue={sp.floor ?? ""} /></Field>
                <Field label="Ascensor"><Select name="elev" defaultValue={sp.elev ?? ""}><option value="">Sin indicar</option><option value="yes">Sí</option><option value="no">No</option></Select></Field>
              </div>
              <div><button className={buttonClass("secondary", "sm")}>Calcular</button></div>
            </form>
            {sim && (sim.ok ? (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 rounded-md border border-line p-3 text-[13px]">
                <dt className="text-ink-2">Zona</dt><dd>{sim.zoneName}</dd>
                <dt className="text-ink-2">Portes</dt><dd className="tabular">{sim.freeShippingApplied ? "Gratis" : m(sim.shippingCents)}</dd>
                <dt className="text-ink-2">Subida</dt><dd className="tabular">{m(sim.upstairsCents)}</dd>
                <dt className="font-medium">Total envío</dt><dd className="font-medium tabular">{m(sim.shippingCents + sim.upstairsCents)}</dd>
                <dt className="text-ink-2">Plazo</dt><dd>{sim.leadDaysMin}–{sim.leadDaysMax} días</dd>
                {sim.notes.map((n, i) => <dd key={i} className="col-span-2 text-[12px] text-ink-3">{n}</dd>)}
              </dl>
            ) : <p className="rounded-md border border-warn/30 bg-warn-soft p-3 text-[13px]">{sim.message}</p>)}
          </section>
        </div>
      </Page>
    </>
  );
}
