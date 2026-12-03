import { Checkbox, Field, Input } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { saveZone } from "@/server/actions/logistics";

type Zone = Record<string, unknown> & { id?: string };
const eur = (c: unknown) => (c == null ? "" : (Number(c) / 100).toFixed(2).replace(".", ",").replace(",00", ""));

export function ZoneForm({ zone }: { zone?: Zone }) {
  const z = zone ?? {};
  return (
    <ActionForm action={saveZone} resetOnSuccess={!zone} className="grid gap-3">
      {zone?.id && <input type="hidden" name="id" value={zone.id} />}
      <div className="grid gap-3 md:grid-cols-[1fr_2fr]">
        <Field label="Nombre"><Input name="name" defaultValue={(z.name as string) ?? ""} placeholder="Madrid capital" required /></Field>
        <Field label="Códigos postales" hint="Prefijos (28), códigos (28013) o rangos (28001-28080), separados por comas."><Input name="postal_codes" defaultValue={((z.postal_codes as string[]) ?? []).join(", ")} required /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Portes base (€)"><Input name="base_cost" inputMode="decimal" defaultValue={eur(z.base_cost_cents)} /></Field>
        <Field label="Por artículo adicional (€)"><Input name="per_extra_item" inputMode="decimal" defaultValue={eur(z.per_extra_item_cents)} /></Field>
        <Field label="Portes gratis desde (€)" hint="Vacío = nunca"><Input name="free_above" inputMode="decimal" defaultValue={eur(z.free_above_cents)} /></Field>
        <Field label="Montaje base (€)"><Input name="assembly_base" inputMode="decimal" defaultValue={eur(z.assembly_base_cents)} /></Field>
        <Field label="Subida a domicilio (€)"><Input name="upstairs_cost" inputMode="decimal" defaultValue={eur(z.upstairs_cost_cents)} /></Field>
        <Field label="Por piso sin ascensor (€)"><Input name="per_floor_no_elevator" inputMode="decimal" defaultValue={eur(z.per_floor_no_elevator_cents)} /></Field>
        <Field label="Máx. pisos sin ascensor" hint="Vacío = sin límite"><Input name="max_floors_no_elevator" type="number" min={0} defaultValue={(z.max_floors_no_elevator as number) ?? ""} /></Field>
        <Field label="Plazo (días hábiles)">
          <div className="flex items-center gap-1.5"><Input name="lead_days_min" type="number" min={0} defaultValue={(z.lead_days_min as number) ?? 3} aria-label="Mínimo" /><span className="text-ink-3">–</span><Input name="lead_days_max" type="number" min={0} defaultValue={(z.lead_days_max as number) ?? 7} aria-label="Máximo" /></div>
        </Field>
      </div>
      {zone && <Checkbox name="active" defaultChecked={z.active !== false} label="Zona activa" />}
      <div><SubmitButton size="sm">{zone ? "Guardar zona" : "Crear zona"}</SubmitButton></div>
    </ActionForm>
  );
}
