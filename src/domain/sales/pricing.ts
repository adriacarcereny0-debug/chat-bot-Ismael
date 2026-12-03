import { db, type DbLike } from "@/lib/db";
import { getPublicProduct, type PublicProduct } from "@/domain/catalog/search";
import { negotiate, type NegotiationItem, type NegotiationSettings, type NegotiationResult } from "@/domain/negotiation/engine";

export interface CartItemInput {
  productId: string;
  variantId?: string | null;
  quantity: number;
}

export interface PricedLine {
  key: string;
  product: PublicProduct;
  variantId: string | null;
  variantName: string | null;
  quantity: number;
  listUnitCents: number; // PVP
  unitCents: number; // precio vigente (oferta pública)
  categorySlug: string | null;
  minUnitCents: number | null; // PRIVADO
  maxDiscountPct: number | null; // PRIVADO
  available: boolean;
  stock: number;
}

export interface StoredOffer {
  items: { key: string; quantity: number }[];
  unitPrices: Record<string, number>;
  totalCents: number;
  expiresAt: string;
  /** Usuario que autorizó un precio excepcional (puede estar por debajo del mínimo). Sólo lo fija el panel. */
  approvedBy?: string;
}

export function itemKey(productId: string, variantId?: string | null) {
  return variantId ? `${productId}:${variantId}` : productId;
}

export async function loadNegotiationSettings(orgId: string, sql: DbLike = db()): Promise<NegotiationSettings> {
  const [s] = await sql`select * from negotiation_settings where org_id = ${orgId}`;
  return {
    enabled: s?.enabled ?? false,
    globalMaxDiscountPct: Number(s?.global_max_discount_pct ?? 0),
    quantityTiers: (s?.quantity_tiers as NegotiationSettings["quantityTiers"]) ?? [],
    bundleRules: (s?.bundle_rules as NegotiationSettings["bundleRules"]) ?? [],
    maxConcessions: Number(s?.max_concessions ?? 2),
    freeShippingAboveCents: (s?.shipping_discount as { free_above_cents?: number | null } | undefined)?.free_above_cents ?? null,
  };
}

/** Resuelve precios reales desde la base de datos (nunca desde la IA). */
export async function priceLines(orgId: string, items: CartItemInput[], sql: DbLike = db()): Promise<{ lines: PricedLine[]; errors: string[] }> {
  const lines: PricedLine[] = [];
  const errors: string[] = [];
  for (const it of items) {
    if (!Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > 50) {
      errors.push(`Cantidad no válida para ${it.productId}`);
      continue;
    }
    const product = await getPublicProduct(orgId, it.productId, sql);
    if (!product) {
      errors.push(`Producto no encontrado: ${it.productId}`);
      continue;
    }
    let unit = product.priceCents;
    let list = product.listPriceCents;
    let stock = product.stock;
    let variantName: string | null = null;
    let variantId: string | null = null;
    if (product.variants.length || it.variantId) {
      const [v] = await sql`select v.*, p.allow_backorder from product_variants v join products p on p.id = v.product_id
        where v.org_id = ${orgId} and v.product_id = ${product.id} and v.active and (v.id::text = ${it.variantId ?? ""} or v.sku = ${it.variantId ?? ""})`;
      if (!v) {
        errors.push(`Hay que indicar una variante válida para ${product.name}`);
        continue;
      }
      variantId = v.id;
      variantName = v.name;
      const pv = product.variants.find((x) => x.id === v.id);
      unit = pv?.priceCents ?? Number(v.sale_price_cents ?? v.price_cents ?? unit);
      list = Number(v.price_cents ?? list);
      stock = Number(v.stock);
    }
    const [priv] = await sql`select min_price_cents, max_discount_pct from product_private where product_id = ${product.id} and org_id = ${orgId}`;
    const [ab] = await sql`select allow_backorder from products where id = ${product.id}`;
    // Mínimo de variante proporcional al del producto
    let minUnit: number | null = priv?.min_price_cents ?? null;
    if (minUnit !== null && variantId && product.priceCents > 0) minUnit = Math.round((minUnit * unit) / product.priceCents);
    lines.push({
      key: itemKey(product.id, variantId),
      product,
      variantId,
      variantName,
      quantity: it.quantity,
      listUnitCents: list,
      unitCents: unit,
      categorySlug: product.categorySlug,
      minUnitCents: minUnit,
      maxDiscountPct: priv?.max_discount_pct != null ? Number(priv.max_discount_pct) : null,
      available: stock >= it.quantity || !!ab?.allow_backorder,
      stock,
    });
  }
  return { lines, errors };
}

export function toNegotiationItems(lines: PricedLine[]): NegotiationItem[] {
  return lines.map((l) => ({
    key: l.key,
    name: l.product.name,
    categorySlug: l.categorySlug,
    quantity: l.quantity,
    unitPriceCents: l.unitCents,
    minUnitPriceCents: l.minUnitCents,
    maxDiscountPct: l.maxDiscountPct,
  }));
}

export function offerMatches(offer: StoredOffer | null | undefined, lines: PricedLine[], now = new Date()): boolean {
  if (!offer || new Date(offer.expiresAt) < now) return false;
  if (offer.items.length !== lines.length) return false;
  return lines.every((l) => offer.items.some((o) => o.key === l.key && o.quantity === l.quantity));
}

/** Precio final de líneas: oferta negociada vigente o descuentos automáticos. */
export function finalUnitPrices(lines: PricedLine[], settings: NegotiationSettings, offer?: StoredOffer | null): { units: Record<string, number>; auto: NegotiationResult } {
  const auto = negotiate({ items: toNegotiationItems(lines), settings: { ...settings, enabled: false }, concessionsSoFar: 0, previousOfferTotalCents: null });
  const units: Record<string, number> = {};
  for (const p of auto.perItem) units[p.key] = p.unitOfferCents;
  if (offerMatches(offer, lines)) {
    for (const l of lines) {
      const o = offer!.unitPrices[l.key];
      // Defensa en profundidad: nunca por debajo del mínimo salvo autorización expresa de una persona
      const floor = offer!.approvedBy ? 0 : (l.minUnitCents ?? 0);
      if (o !== undefined) units[l.key] = Math.min(units[l.key], Math.max(o, floor));
    }
  }
  return { units, auto };
}
