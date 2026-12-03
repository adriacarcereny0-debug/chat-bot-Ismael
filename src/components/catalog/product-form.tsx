import { ActionForm, SubmitButton } from "@/components/ui/client";
import { Checkbox, Field, Input, Section, Select, Textarea } from "@/components/ui";
import { saveProduct } from "@/server/actions/catalog";

type P = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const eur = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));

export function ProductForm({ p, categories, related, currency }: { p?: P; categories: { id: string; name: string }[]; related?: string; currency: string }) {
  return (
    <ActionForm action={saveProduct}>
      {p && <input type="hidden" name="id" value={p.id} />}
      <Section title="Información" description="Lo que la IA describe al cliente. Una buena descripción mejora las recomendaciones.">
        <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
          <Field label="Nombre" className="sm:col-span-2"><Input name="name" required defaultValue={p?.name} /></Field>
          <Field label="Referencia"><Input name="reference" required defaultValue={p?.reference} className="font-mono uppercase" /></Field>
          <Field label="Categoría">
            <Select name="category_id" defaultValue={p?.category_id ?? ""}>
              <option value="">Sin categoría</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Descripción" className="sm:col-span-2"><Textarea name="description" rows={4} defaultValue={p?.description} /></Field>
          <Field label="Colores" hint="Separados por comas"><Input name="colors" defaultValue={p?.colors?.join(", ")} /></Field>
          <Field label="Materiales" hint="Separados por comas"><Input name="materials" defaultValue={p?.materials?.join(", ")} /></Field>
          <Field label="Etiquetas" hint="Sinónimos o estilos: nórdico, juvenil…" className="sm:col-span-2"><Input name="tags" defaultValue={p?.tags?.join(", ")} /></Field>
        </div>
      </Section>
      <Section title="Precio y stock" description={`Importes en ${currency}, IVA incluido. El precio mínimo y el coste nunca se muestran al cliente ni a la IA.`}>
        <div className="grid max-w-2xl gap-3 sm:grid-cols-3">
          <Field label="Precio de venta"><Input name="price" inputMode="decimal" required defaultValue={eur(p?.price_cents)} /></Field>
          <Field label="Precio de oferta"><Input name="sale_price" inputMode="decimal" defaultValue={eur(p?.sale_price_cents)} /></Field>
          <Field label="Oferta válida hasta"><Input name="sale_ends_at" type="date" defaultValue={p?.sale_ends_at ? new Date(p.sale_ends_at).toISOString().slice(0, 10) : ""} /></Field>
          <Field label="Precio mínimo autorizado" hint="Suelo de negociación"><Input name="min_price" inputMode="decimal" defaultValue={eur(p?.min_price_cents)} /></Field>
          <Field label="Descuento máx. (%)" hint="Vacío = el global"><Input name="max_discount_pct" inputMode="decimal" defaultValue={p?.max_discount_pct ?? ""} /></Field>
          <Field label="Coste (privado)" hint="Para márgenes"><Input name="cost" inputMode="decimal" defaultValue={eur(p?.cost_cents)} /></Field>
          <Field label="Stock"><Input name="stock" type="number" defaultValue={p?.stock ?? 0} /></Field>
          <div className="sm:col-span-2 grid content-end">
            <Checkbox name="allow_backorder" defaultChecked={p?.allow_backorder} label="Se puede vender sin stock (bajo pedido)" />
          </div>
        </div>
      </Section>
      <Section title="Medidas" description="Ancho × largo/fondo × alto, en cm. Permiten búsquedas como «canapé 150x190».">
        <div className="grid max-w-2xl gap-3 sm:grid-cols-4">
          <Field label="Ancho"><Input name="width_cm" inputMode="decimal" defaultValue={p?.width_cm ?? ""} /></Field>
          <Field label="Largo / fondo"><Input name="length_cm" inputMode="decimal" defaultValue={p?.length_cm ?? ""} /></Field>
          <Field label="Alto"><Input name="height_cm" inputMode="decimal" defaultValue={p?.height_cm ?? ""} /></Field>
          <Field label="Texto libre"><Input name="dimensions_text" defaultValue={p?.dimensions_text ?? ""} placeholder="Ej. 3 plazas" /></Field>
        </div>
      </Section>
      <Section title="Entrega y garantía" description="La IA sólo da plazos orientativos; las fechas concretas salen de las franjas de entrega.">
        <div className="grid max-w-2xl gap-3 sm:grid-cols-3">
          <Field label="Plazo mín. (días)"><Input name="delivery_days_min" type="number" defaultValue={p?.delivery_days_min ?? ""} /></Field>
          <Field label="Plazo máx. (días)"><Input name="delivery_days_max" type="number" defaultValue={p?.delivery_days_max ?? ""} /></Field>
          <Field label="Garantía (meses)"><Input name="warranty_months" type="number" defaultValue={p?.warranty_months ?? ""} /></Field>
          <Field label="Transporte propio" hint="Vacío = según zona"><Input name="shipping_cost" inputMode="decimal" defaultValue={eur(p?.shipping_cost_cents)} /></Field>
          <Field label="Coste de montaje" hint="Vacío = según zona"><Input name="assembly_cost" inputMode="decimal" defaultValue={eur(p?.assembly_cost_cents)} /></Field>
          <div className="grid content-end"><Checkbox name="assembly_available" defaultChecked={p?.assembly_available} label="Admite montaje" /></div>
          <Field label="Complementos" hint="Referencias separadas por comas (p. ej. colchón para un canapé)" className="sm:col-span-3"><Input name="related" defaultValue={related} className="font-mono" /></Field>
        </div>
      </Section>
      <Section title="Publicación">
        <Checkbox name="active" defaultChecked={p ? p.active : true} label="Activo" hint="Si está inactivo, la IA no lo ofrecerá." />
        <div className="mt-4"><SubmitButton>{p ? "Guardar cambios" : "Crear producto"}</SubmitButton></div>
      </Section>
    </ActionForm>
  );
}
