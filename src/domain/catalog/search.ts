import { db, type DbLike } from "@/lib/db";
import { normalize } from "@/lib/text";
import type { ProductFilters } from "./query";

/** Vista pública de un producto (NUNCA incluye coste, margen ni precio mínimo). */
export interface PublicVariant {
  id: string;
  name: string;
  color: string | null;
  widthCm: number | null;
  lengthCm: number | null;
  heightCm: number | null;
  priceCents: number;
  listPriceCents: number;
  stock: number;
}

export interface PublicProduct {
  id: string;
  name: string;
  reference: string;
  category: string | null;
  categorySlug: string | null;
  description: string;
  priceCents: number; // precio vigente
  listPriceCents: number; // PVP sin oferta
  onSale: boolean;
  saleEndsAt: string | null;
  stock: number;
  availability: "in_stock" | "low_stock" | "backorder" | "out_of_stock";
  colors: string[];
  materials: string[];
  widthCm: number | null;
  lengthCm: number | null;
  heightCm: number | null;
  dimensionsText: string | null;
  deliveryDaysMin: number | null;
  deliveryDaysMax: number | null;
  shippingCostCents: number | null;
  assemblyAvailable: boolean;
  assemblyCostCents: number | null;
  warrantyMonths: number | null;
  variants: PublicVariant[];
  mediaCount: number;
}

const DIM_TOLERANCE = 2.5;

export function availabilityOf(stock: number, allowBackorder: boolean): PublicProduct["availability"] {
  if (stock > 3) return "in_stock";
  if (stock > 0) return "low_stock";
  return allowBackorder ? "backorder" : "out_of_stock";
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function n(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

export function mapProduct(r: Row, variants: Row[]): PublicProduct {
  const stock = Number(r.stock) + variants.reduce((a, v) => a + Math.max(0, Number(v.stock)), 0);
  return {
    id: r.id,
    name: r.name,
    reference: r.reference,
    category: r.category_name ?? null,
    categorySlug: r.category_slug ?? null,
    description: r.description,
    priceCents: Number(r.effective_price),
    listPriceCents: Number(r.price_cents),
    onSale: Number(r.effective_price) < Number(r.price_cents),
    saleEndsAt: r.sale_ends_at ? new Date(r.sale_ends_at).toISOString() : null,
    stock,
    availability: availabilityOf(stock, r.allow_backorder),
    colors: r.colors ?? [],
    materials: r.materials ?? [],
    widthCm: n(r.width_cm),
    lengthCm: n(r.length_cm),
    heightCm: n(r.height_cm),
    dimensionsText: r.dimensions_text,
    deliveryDaysMin: r.delivery_days_min,
    deliveryDaysMax: r.delivery_days_max,
    shippingCostCents: r.shipping_cost_cents,
    assemblyAvailable: r.assembly_available,
    assemblyCostCents: r.assembly_cost_cents,
    warrantyMonths: r.warranty_months,
    mediaCount: Number(r.media_count ?? 0),
    variants: variants.map((v) => ({
      id: v.id,
      name: v.name,
      color: v.color,
      widthCm: n(v.width_cm),
      lengthCm: n(v.length_cm),
      heightCm: n(v.height_cm),
      priceCents: Number(v.effective_price),
      listPriceCents: Number(v.price_cents ?? r.price_cents),
      stock: Number(v.stock),
    })),
  };
}

const EFFECTIVE_PRICE = `case when p.sale_price_cents is not null and (p.sale_ends_at is null or p.sale_ends_at > now()) then p.sale_price_cents else p.price_cents end`;
const VARIANT_PRICE = `coalesce(case when v.sale_price_cents is not null and (p.sale_ends_at is null or p.sale_ends_at > now()) then v.sale_price_cents end, v.price_cents, ${EFFECTIVE_PRICE})`;

async function loadVariants(sql: DbLike, orgId: string, productIds: string[]): Promise<Map<string, Row[]>> {
  const map = new Map<string, Row[]>();
  if (!productIds.length) return map;
  const rows = await sql.unsafe(
    `select v.*, ${VARIANT_PRICE} as effective_price from product_variants v join products p on p.id = v.product_id
     where v.org_id = $1 and v.product_id = any($2::uuid[]) and v.active order by v.product_id, effective_price`,
    [orgId, productIds],
  );
  for (const v of rows) {
    const arr = map.get(v.product_id) ?? [];
    arr.push(v);
    map.set(v.product_id, arr);
  }
  return map;
}

/**
 * Búsqueda de productos que CUMPLEN realmente las condiciones (medidas, precio,
 * categoría, color, material, stock). Si un producto tiene variantes, la condición
 * de medida/precio/color se evalúa contra las variantes y sólo se devuelven
 * las que encajan.
 */
export async function searchProducts(orgId: string, f: ProductFilters, sql: DbLike = db()): Promise<PublicProduct[]> {
  const params: unknown[] = [orgId];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const where: string[] = ["p.org_id = $1", "p.active", "p.deleted_at is null"];

  if (f.category) {
    const c = normalize(f.category);
    where.push(`exists (select 1 from categories c where c.id = p.category_id and (c.slug = ${p(c)} or ${p(c)} = any(c.synonyms) or public.f_unaccent(lower(c.name)) = ${p(c)}))`);
  }

  // Condiciones evaluables a nivel de variante o de producto
  const variantConds: string[] = [];
  const productConds: string[] = [];
  if (f.maxPriceCents != null) {
    const ph = p(f.maxPriceCents);
    productConds.push(`${EFFECTIVE_PRICE} <= ${ph}`);
    variantConds.push(`${VARIANT_PRICE} <= ${ph}`);
  }
  if (f.minPriceCents != null) {
    const ph = p(f.minPriceCents);
    productConds.push(`${EFFECTIVE_PRICE} >= ${ph}`);
    variantConds.push(`${VARIANT_PRICE} >= ${ph}`);
  }
  if (f.widthCm != null) {
    const w = p(f.widthCm);
    if (f.lengthCm != null) {
      const l = p(f.lengthCm);
      productConds.push(`((abs(p.width_cm - ${w}) <= ${DIM_TOLERANCE} and abs(p.length_cm - ${l}) <= ${DIM_TOLERANCE}) or (abs(p.width_cm - ${l}) <= ${DIM_TOLERANCE} and abs(p.length_cm - ${w}) <= ${DIM_TOLERANCE}))`);
      variantConds.push(`((abs(coalesce(v.width_cm, p.width_cm) - ${w}) <= ${DIM_TOLERANCE} and abs(coalesce(v.length_cm, p.length_cm) - ${l}) <= ${DIM_TOLERANCE}) or (abs(coalesce(v.width_cm, p.width_cm) - ${l}) <= ${DIM_TOLERANCE} and abs(coalesce(v.length_cm, p.length_cm) - ${w}) <= ${DIM_TOLERANCE}))`);
    } else {
      productConds.push(`abs(p.width_cm - ${w}) <= ${DIM_TOLERANCE}`);
      variantConds.push(`abs(coalesce(v.width_cm, p.width_cm) - ${w}) <= ${DIM_TOLERANCE}`);
    }
  }
  if (f.color) {
    const c = p(`%${normalize(f.color)}%`);
    productConds.push(`public.f_unaccent(lower(public.f_arr(p.colors))) like ${c}`);
    variantConds.push(`(public.f_unaccent(lower(coalesce(v.color, ''))) like ${c} or public.f_unaccent(lower(public.f_arr(p.colors))) like ${c})`);
  }
  if (f.inStockOnly) {
    productConds.push(`(p.stock > 0 or p.allow_backorder)`);
    variantConds.push(`(v.stock > 0 or p.allow_backorder)`);
  }
  if (productConds.length) {
    where.push(`(
      (not exists (select 1 from product_variants v0 where v0.product_id = p.id and v0.active) and ${productConds.join(" and ")})
      or exists (select 1 from product_variants v where v.product_id = p.id and v.active and ${variantConds.join(" and ")})
    )`);
  }
  if (f.material) where.push(`public.f_unaccent(lower(public.f_arr(p.materials) || ' ' || p.description)) like ${p(`%${normalize(f.material)}%`)}`);
  if (f.onSaleOnly) where.push(`p.sale_price_cents is not null and (p.sale_ends_at is null or p.sale_ends_at > now())`);

  let rank = "0";
  if (f.text && f.text.trim()) {
    const q = p(normalize(f.text));
    // texto: FTS o similitud trigram (tolera faltas de ortografía)
    where.push(`(p.search_tsv @@ websearch_to_tsquery('spanish', ${q}) or similarity(public.f_unaccent(lower(p.name)), ${q}) > 0.25 or public.f_unaccent(lower(p.reference)) = ${q}
      or exists (select 1 from unnest(string_to_array(${q}, ' ')) w where length(w) > 3 and word_similarity(w, public.f_unaccent(lower(p.name || ' ' || public.f_arr(p.tags)))) > 0.6))`);
    rank = `(ts_rank(p.search_tsv, websearch_to_tsquery('spanish', ${q})) + similarity(public.f_unaccent(lower(p.name)), ${q}))`;
  }

  const limit = Math.min(Math.max(f.limit ?? 5, 1), 10);
  const rows = await sql.unsafe(
    `select p.*, ${EFFECTIVE_PRICE} as effective_price, c.name as category_name, c.slug as category_slug,
       (select count(*) from product_media m where m.product_id = p.id) as media_count,
       ${rank} as rank
     from products p left join categories c on c.id = p.category_id
     where ${where.join(" and ")}
     order by (p.stock > 0 or p.allow_backorder) desc, rank desc, effective_price asc
     limit ${limit}`,
    params as never[],
  );
  const variants = await loadVariants(sql, orgId, rows.map((r) => r.id));

  return rows.map((r) => {
    let vs = variants.get(r.id) ?? [];
    // Filtra variantes que no cumplen las condiciones
    vs = vs.filter((v) => {
      const price = Number(v.effective_price);
      if (f.maxPriceCents != null && price > f.maxPriceCents) return false;
      if (f.minPriceCents != null && price < f.minPriceCents) return false;
      const w = n(v.width_cm) ?? n(r.width_cm);
      const l = n(v.length_cm) ?? n(r.length_cm);
      if (f.widthCm != null && w != null) {
        const ok1 = Math.abs(w - f.widthCm) <= DIM_TOLERANCE && (f.lengthCm == null || (l != null && Math.abs(l - f.lengthCm) <= DIM_TOLERANCE));
        const ok2 = f.lengthCm != null && l != null && Math.abs(l - f.widthCm) <= DIM_TOLERANCE && Math.abs(w - f.lengthCm) <= DIM_TOLERANCE;
        if (!ok1 && !ok2) return false;
      }
      if (f.color && !normalize(`${v.color ?? ""} ${(r.colors ?? []).join(" ")}`).includes(normalize(f.color))) return false;
      if (f.inStockOnly && Number(v.stock) <= 0 && !r.allow_backorder) return false;
      return true;
    });
    return mapProduct(r, vs);
  });
}

export async function getPublicProduct(orgId: string, productId: string, sql: DbLike = db()): Promise<PublicProduct | null> {
  const rows = await sql.unsafe(
    `select p.*, ${EFFECTIVE_PRICE} as effective_price, c.name as category_name, c.slug as category_slug,
       (select count(*) from product_media m where m.product_id = p.id) as media_count
     from products p left join categories c on c.id = p.category_id
     where p.org_id = $1 and (p.id::text = $2 or p.reference = $2) and p.deleted_at is null limit 1`,
    [orgId, productId],
  );
  if (!rows.length) return null;
  const variants = await loadVariants(sql, orgId, [rows[0].id]);
  return mapProduct(rows[0], variants.get(rows[0].id) ?? []);
}

/** Alternativas: misma categoría, disponibles y en rango de precio ±35 %. */
export async function findAlternatives(orgId: string, productId: string, sql: DbLike = db()): Promise<PublicProduct[]> {
  const base = await getPublicProduct(orgId, productId, sql);
  if (!base) return [];
  const related = await sql.unsafe(
    `select related_id from product_relations where org_id = $1 and product_id = $2 and kind in ('alternative','related')`,
    [orgId, base.id],
  );
  const explicit = (await Promise.all(related.map((r) => getPublicProduct(orgId, r.related_id, sql)))).filter(
    (p): p is PublicProduct => !!p && p.availability !== "out_of_stock",
  );
  const similar = await searchProducts(
    orgId,
    {
      category: base.categorySlug,
      widthCm: base.widthCm,
      lengthCm: base.lengthCm,
      maxPriceCents: Math.round(base.priceCents * 1.35),
      minPriceCents: Math.round(base.priceCents * 0.65),
      inStockOnly: true,
      limit: 5,
    },
    sql,
  );
  const seen = new Set([base.id]);
  return [...explicit, ...similar].filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true))).slice(0, 4);
}

export async function findComplements(orgId: string, productId: string, sql: DbLike = db()): Promise<PublicProduct[]> {
  const rows = await sql.unsafe(`select related_id from product_relations where org_id = $1 and product_id = $2 and kind = 'complement' limit 4`, [orgId, productId]);
  return (await Promise.all(rows.map((r) => getPublicProduct(orgId, r.related_id, sql)))).filter((p): p is PublicProduct => !!p && p.availability !== "out_of_stock");
}
