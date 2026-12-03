/**
 * Motor de negociación determinista. La IA NUNCA decide precios: solicita una
 * oferta a este motor (vía herramienta) y sólo puede comunicar lo que devuelve.
 * Garantías:
 *  - Nunca por debajo del precio mínimo autorizado (min_price) de cada producto.
 *  - Nunca por encima del descuento máximo (por producto o global).
 *  - Concesiones escalonadas y limitadas por conversación.
 *  - Si el cliente pide más de lo autorizado => escalado al vendedor.
 */

export interface NegotiationSettings {
  enabled: boolean;
  globalMaxDiscountPct: number;
  quantityTiers: { min_qty: number; discount_pct: number }[];
  bundleRules: { name: string; category_slugs: string[]; discount_pct: number }[];
  maxConcessions: number;
  /** Portes base gratis a partir de este importe neto (la subida y el montaje se cobran aparte). */
  freeShippingAboveCents?: number | null;
}

export interface NegotiationItem {
  key: string; // productId[:variantId]
  name: string;
  categorySlug: string | null;
  quantity: number;
  unitPriceCents: number; // precio vigente (ya con oferta pública si la hay)
  minUnitPriceCents: number | null; // privado
  maxDiscountPct: number | null; // privado
}

export interface NegotiationInput {
  items: NegotiationItem[];
  settings: NegotiationSettings;
  concessionsSoFar: number;
  previousOfferTotalCents: number | null;
  requestedTotalCents?: number | null;
  requestedDiscountPct?: number | null;
}

export type NegotiationDecision =
  | "no_negotiation" // negociación desactivada: sólo descuentos automáticos
  | "accept" // lo pedido está dentro de lo autorizado
  | "counter" // contraoferta escalonada
  | "final_offer" // ya no hay más margen: se ofrece el mejor precio
  | "escalate"; // se pide más de lo autorizado: pasar a vendedor

export interface NegotiationResult {
  decision: NegotiationDecision;
  listTotalCents: number;
  automaticDiscountCents: number;
  automaticReasons: string[];
  offerTotalCents: number; // total ofertable ahora
  floorTotalCents: number; // privado: no se expone a la IA
  discountPct: number; // descuento total respecto a lista
  concessionsUsed: number;
  perItem: { key: string; unitOfferCents: number }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function automaticDiscountPct(items: NegotiationItem[], s: NegotiationSettings): { pct: number; reasons: string[] } {
  const reasons: string[] = [];
  const qty = items.reduce((a, i) => a + i.quantity, 0);
  let pct = 0;
  const tier = [...s.quantityTiers].filter((t) => qty >= t.min_qty).sort((a, b) => b.discount_pct - a.discount_pct)[0];
  if (tier) {
    pct += tier.discount_pct;
    reasons.push(`Descuento por cantidad (${tier.min_qty}+ uds): ${tier.discount_pct}%`);
  }
  const slugs = new Set(items.map((i) => i.categorySlug).filter(Boolean));
  const bundle = [...s.bundleRules]
    .filter((b) => b.category_slugs.length > 0 && b.category_slugs.every((c) => slugs.has(c)))
    .sort((a, b) => b.discount_pct - a.discount_pct)[0];
  if (bundle) {
    pct += bundle.discount_pct;
    reasons.push(`Pack ${bundle.name}: ${bundle.discount_pct}%`);
  }
  return { pct, reasons };
}

function itemFloorUnit(i: NegotiationItem, s: NegotiationSettings): number {
  const maxPct = Math.min(i.maxDiscountPct ?? s.globalMaxDiscountPct, 90);
  const byPct = Math.ceil(i.unitPriceCents * (1 - maxPct / 100));
  const byMin = i.minUnitPriceCents ?? 0;
  // El precio mínimo autorizado manda; el % máximo también limita.
  return Math.min(i.unitPriceCents, Math.max(byPct, byMin));
}

export function negotiate(input: NegotiationInput): NegotiationResult {
  const { items, settings } = input;
  const listTotal = items.reduce((a, i) => a + i.unitPriceCents * i.quantity, 0);
  const auto = automaticDiscountPct(items, settings);

  // Suelo por item: nunca por debajo del mínimo autorizado
  const floors = items.map((i) => ({ key: i.key, unit: itemFloorUnit(i, settings), qty: i.quantity, list: i.unitPriceCents }));
  const floorTotal = floors.reduce((a, f) => a + f.unit * f.qty, 0);

  // Descuento automático (también limitado por el suelo)
  const autoUnits = floors.map((f) => ({ key: f.key, unit: Math.max(f.unit, Math.round(f.list * (1 - auto.pct / 100))), qty: f.qty }));
  const autoTotal = autoUnits.reduce((a, u) => a + u.unit * u.qty, 0);
  const automaticDiscountCents = listTotal - autoTotal;

  const base = (decision: NegotiationDecision, total: number, units: { key: string; unit: number; qty: number }[], used: number): NegotiationResult => ({
    decision,
    listTotalCents: listTotal,
    automaticDiscountCents,
    automaticReasons: auto.reasons,
    offerTotalCents: total,
    floorTotalCents: floorTotal,
    discountPct: listTotal ? round2(((listTotal - total) / listTotal) * 100) : 0,
    concessionsUsed: used,
    perItem: units.map((u) => ({ key: u.key, unitOfferCents: u.unit })),
  });

  if (!settings.enabled || listTotal === 0) return base("no_negotiation", autoTotal, autoUnits, input.concessionsSoFar);

  // Reparte un total objetivo proporcionalmente respetando el suelo de cada item
  const distribute = (targetTotal: number) => {
    const t = Math.max(floorTotal, Math.min(autoTotal, targetTotal));
    const room = autoTotal - floorTotal;
    const ratio = room === 0 ? 0 : (autoTotal - t) / room;
    const units = autoUnits.map((u, idx) => {
      const f = floors[idx];
      return { key: u.key, unit: Math.max(f.unit, Math.round(u.unit - (u.unit - f.unit) * ratio)), qty: u.qty };
    });
    return { units, total: units.reduce((a, u) => a + u.unit * u.qty, 0) };
  };

  let requestedTotal: number | null = input.requestedTotalCents ?? null;
  if (requestedTotal === null && input.requestedDiscountPct != null) {
    requestedTotal = Math.round(listTotal * (1 - input.requestedDiscountPct / 100));
  }

  const room = autoTotal - floorTotal;
  const used = input.concessionsSoFar;
  const prev = Math.min(input.previousOfferTotalCents ?? autoTotal, autoTotal);
  const exhausted = room <= 0 || used >= settings.maxConcessions;

  // Siguiente escalón: 1ª concesión => 50 % del margen, la última => 100 %
  const step = used + 1 >= settings.maxConcessions ? 1 : 0.5 * Math.pow(1.5, used);
  const staged = exhausted ? distribute(prev) : distribute(Math.min(prev, Math.round(autoTotal - room * Math.min(1, step))));
  const usedAfter = exhausted ? used : used + 1;

  if (requestedTotal !== null) {
    // Pide más de lo autorizado => se ofrece lo máximo posible y se escala al vendedor
    if (requestedTotal < floorTotal) return base("escalate", staged.total, staged.units, usedAfter);
    // Petición razonable: se acepta si alcanza el escalón actual (o ya no quedan escalones)
    if (requestedTotal >= staged.total || exhausted || staged.total <= floorTotal) {
      const d = distribute(Math.min(Math.max(requestedTotal, floorTotal), prev));
      return base("accept", d.total, d.units, usedAfter);
    }
    return base("counter", staged.total, staged.units, usedAfter);
  }

  if (exhausted) return base("final_offer", staged.total, staged.units, used);
  return base(staged.total <= floorTotal ? "final_offer" : "counter", staged.total, staged.units, usedAfter);
}
