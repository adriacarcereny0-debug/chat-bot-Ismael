import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Checkbox, Field, Input, Notice, Page, Section, Textarea } from "@/components/ui";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { AiHeader } from "@/components/ai/header";
import { saveNegotiation } from "@/server/actions/ai";

export const metadata = { title: "Negociación" };

export default async function NegotiationPage() {
  const ctx = await requirePage("viewer");
  const sql = db();
  const [s] = await sql`select * from negotiation_settings where org_id = ${ctx.orgId}`;
  const cats = await sql`select slug, name from categories where org_id = ${ctx.orgId} order by sort, name`;
  const [{ with_min }] = await sql`select count(*)::int as with_min from product_private pp join products p on p.id = pp.product_id where p.org_id = ${ctx.orgId} and p.deleted_at is null and pp.min_price_cents is not null`;
  const [{ total }] = await sql`select count(*)::int as total from products where org_id = ${ctx.orgId} and deleted_at is null and active`;
  const editable = can(ctx, "admin");
  const tiers = [...(s.quantity_tiers as { min_qty: number; discount_pct: number }[]), { min_qty: "", discount_pct: "" }, { min_qty: "", discount_pct: "" }];
  const bundles = [...(s.bundle_rules as { name: string; category_slugs: string[]; discount_pct: number }[]), { name: "", category_slugs: [], discount_pct: "" }];
  const ship = (s.shipping_discount ?? {}) as { free_above_cents?: number | null };
  return (
    <>
      <AiHeader active="/ai/negotiation" />
      <Page>
        <ActionForm action={saveNegotiation} className="max-w-5xl">
          <fieldset disabled={!editable} className="contents">
            <div className="mb-6 grid gap-3">
              <Notice tone="accent" title="Cómo funciona">
                La IA nunca calcula descuentos: pide al servidor una oferta y éste aplica estas reglas, el precio mínimo y el % máximo de cada producto. Las concesiones son escalonadas y nunca se revelan márgenes ni mínimos. Si el cliente pide más, la conversación pasa a una persona (Ventas → Descuentos).
              </Notice>
              {total > 0 && with_min < total && <Notice tone="warn">{total - with_min} de {total} productos activos no tienen precio mínimo. En ellos sólo se aplicará el % máximo global o el del producto.</Notice>}
            </div>
            <Section title="General">
              <div className="grid gap-4 md:grid-cols-3">
                <div className="md:col-span-3"><Checkbox name="enabled" defaultChecked={s.enabled} label="Permitir que la IA negocie" hint="Si está desactivado, sólo aplica descuentos automáticos (cantidad y packs) y escala cualquier petición." /></div>
                <Field label="Descuento máximo global (%)" hint="Tope aunque el mínimo del producto permita más."><Input name="global_max_discount_pct" inputMode="decimal" defaultValue={String(Number(s.global_max_discount_pct))} /></Field>
                <Field label="Concesiones por conversación" hint="Cuántas veces puede mejorar su oferta (0-5)."><Input type="number" min={0} max={5} name="max_concessions" defaultValue={s.max_concessions} /></Field>
              </div>
            </Section>
            <Section title="Por cantidad" description="Se aplica automáticamente sobre el producto cuando se compran varias unidades.">
              <div className="grid max-w-md gap-2">
                <div className="grid grid-cols-2 gap-2 text-[12px] font-medium text-ink-2"><span>Desde (unidades)</span><span>Descuento (%)</span></div>
                {tiers.map((t, i) => (
                  <div key={i} className="grid grid-cols-2 gap-2">
                    <Input name="tier_qty" type="number" min={2} defaultValue={t.min_qty} aria-label="Desde unidades" />
                    <Input name="tier_pct" inputMode="decimal" defaultValue={t.discount_pct} aria-label="Descuento" />
                  </div>
                ))}
              </div>
            </Section>
            <Section title="Packs" description="Descuento cuando el pedido incluye productos de todas las categorías indicadas (por su identificador).">
              <div className="grid gap-2">
                <div className="grid grid-cols-[1fr_1.4fr_110px] gap-2 text-[12px] font-medium text-ink-2"><span>Nombre</span><span>Categorías (separadas por comas)</span><span>Descuento (%)</span></div>
                {bundles.map((b, i) => (
                  <div key={i} className="grid grid-cols-[1fr_1.4fr_110px] gap-2">
                    <Input name="bundle_name" defaultValue={b.name} placeholder="Ej.: Pack descanso" aria-label="Nombre del pack" />
                    <Input name="bundle_cats" defaultValue={b.category_slugs.join(", ")} list="cat-slugs" placeholder="canapes, colchones" aria-label="Categorías" />
                    <Input name="bundle_pct" inputMode="decimal" defaultValue={b.discount_pct} aria-label="Descuento" />
                  </div>
                ))}
                <datalist id="cat-slugs">{cats.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</datalist>
                {cats.length > 0 && <p className="text-[12px] text-ink-3">Categorías: {cats.map((c) => `${c.slug} (${c.name})`).join(" · ")}</p>}
              </div>
            </Section>
            <Section title="Transporte">
              <Field label="Portes gratis a partir de (€)" className="max-w-xs" hint="Importe neto del pedido. La subida a domicilio y el montaje se siguen cobrando. Vacío = según cada zona de reparto."><Input name="free_shipping_above" inputMode="decimal" defaultValue={ship.free_above_cents ? String(ship.free_above_cents / 100) : ""} /></Field>
            </Section>
            <Section title="Condiciones especiales" description="Texto informativo para la IA (no altera el cálculo).">
              <Textarea name="special_conditions" rows={3} defaultValue={s.special_conditions} placeholder="Ej.: Los productos de exposición no admiten negociación." />
            </Section>
            {editable && <div className="sticky bottom-0 border-t border-line bg-bg/95 py-3 backdrop-blur"><SubmitButton>Guardar reglas</SubmitButton></div>}
          </fieldset>
        </ActionForm>
      </Page>
    </>
  );
}
