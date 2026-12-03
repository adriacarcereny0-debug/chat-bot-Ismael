/**
 * Cálculo logístico determinista: cobertura por código postal, portes,
 * subida a domicilio, montaje y plazos. Sin fechas inventadas.
 */

export interface ShippingZone {
  id: string;
  name: string;
  postal_codes: string[];
  base_cost_cents: number;
  per_extra_item_cents: number;
  free_above_cents: number | null;
  upstairs_cost_cents: number;
  per_floor_no_elevator_cents: number;
  max_floors_no_elevator: number | null;
  assembly_base_cents: number;
  lead_days_min: number;
  lead_days_max: number;
  active: boolean;
  sort?: number;
}

export function normalizePostalCode(cp: string): string | null {
  const d = cp.replace(/\D/g, "");
  if (d.length === 4) return `0${d}`; // "8001" -> "08001"
  return d.length === 5 ? d : null;
}

/** Patrones admitidos: prefijo ("28", "280"), código exacto, rango ("28001-28080") o "*". */
export function postalCodeMatches(cp: string, pattern: string): boolean {
  const p = pattern.trim();
  if (p === "*") return true;
  const range = p.match(/^(\d{5})\s*-\s*(\d{5})$/);
  if (range) {
    const n = Number(cp);
    return n >= Number(range[1]) && n <= Number(range[2]);
  }
  return /^\d{1,5}$/.test(p) && cp.startsWith(p);
}

/** Zona más específica que cubre el código postal (prefijo más largo). */
export function findZone(postalCode: string, zones: ShippingZone[]): ShippingZone | null {
  const cp = normalizePostalCode(postalCode);
  if (!cp) return null;
  let best: { zone: ShippingZone; score: number } | null = null;
  for (const z of zones) {
    if (!z.active) continue;
    for (const pat of z.postal_codes) {
      if (!postalCodeMatches(cp, pat)) continue;
      const score = pat === "*" ? 0 : pat.includes("-") ? 4 : pat.length;
      if (!best || score > best.score || (score === best.score && (z.sort ?? 0) < (best.zone.sort ?? 0))) best = { zone: z, score };
    }
  }
  return best?.zone ?? null;
}

export interface ShippingLine {
  quantity: number;
  unitPriceCents: number;
  productShippingCents: number | null;
  assemblyAvailable: boolean;
  assemblyCostCents: number | null;
  wantsAssembly: boolean;
}

export interface ShippingRequest {
  postalCode: string;
  deliveryType: "street" | "upstairs" | "pickup";
  floor?: number | null;
  hasElevator?: boolean | null;
  lines: ShippingLine[];
  subtotalCents: number;
}

export type ShippingQuote =
  | {
      ok: true;
      zoneId: string | null;
      zoneName: string;
      shippingCents: number;
      upstairsCents: number;
      assemblyCents: number;
      totalCents: number;
      freeShippingApplied: boolean;
      leadDaysMin: number;
      leadDaysMax: number;
      assemblyUnavailableFor: number; // nº de líneas que pidieron montaje sin tenerlo
      notes: string[];
    }
  | { ok: false; reason: "invalid_postal_code" | "not_covered" | "needs_elevator_info" | "needs_floor" | "too_many_floors"; message: string };

export function quoteShipping(req: ShippingRequest, zones: ShippingZone[]): ShippingQuote {
  if (req.deliveryType === "pickup") {
    return {
      ok: true,
      zoneId: null,
      zoneName: "Recogida en tienda",
      shippingCents: 0,
      upstairsCents: 0,
      assemblyCents: 0,
      totalCents: 0,
      freeShippingApplied: false,
      leadDaysMin: 0,
      leadDaysMax: 0,
      assemblyUnavailableFor: 0,
      notes: ["Recogida en tienda sin coste de transporte."],
    };
  }
  const cp = normalizePostalCode(req.postalCode);
  if (!cp) return { ok: false, reason: "invalid_postal_code", message: "El código postal no es válido." };
  const zone = findZone(cp, zones);
  if (!zone) return { ok: false, reason: "not_covered", message: `No tenemos cobertura de reparto configurada para el CP ${cp}.` };

  const notes: string[] = [];
  const qty = req.lines.reduce((a, l) => a + l.quantity, 0);
  const maxProductShipping = Math.max(0, ...req.lines.map((l) => l.productShippingCents ?? 0));
  let shipping = Math.max(zone.base_cost_cents, maxProductShipping) + Math.max(0, qty - 1) * zone.per_extra_item_cents;
  let freeShippingApplied = false;
  if (zone.free_above_cents !== null && req.subtotalCents >= zone.free_above_cents) {
    shipping = 0;
    freeShippingApplied = true;
    notes.push("Portes gratuitos por importe del pedido.");
  }

  let upstairs = 0;
  if (req.deliveryType === "upstairs") {
    if (req.floor === undefined || req.floor === null) return { ok: false, reason: "needs_floor", message: "Necesito saber en qué planta es la entrega." };
    if (req.floor > 0 && (req.hasElevator === undefined || req.hasElevator === null)) {
      return { ok: false, reason: "needs_elevator_info", message: "Necesito saber si el edificio tiene ascensor." };
    }
    upstairs = zone.upstairs_cost_cents;
    if (req.floor > 0 && req.hasElevator === false) {
      if (zone.max_floors_no_elevator !== null && req.floor > zone.max_floors_no_elevator) {
        return { ok: false, reason: "too_many_floors", message: `Sin ascensor subimos como máximo hasta la planta ${zone.max_floors_no_elevator}. Lo consulto con el equipo.` };
      }
      upstairs += req.floor * zone.per_floor_no_elevator_cents;
    }
  }

  let assembly = 0;
  let assemblyUnavailableFor = 0;
  for (const l of req.lines) {
    if (!l.wantsAssembly) continue;
    if (!l.assemblyAvailable) {
      assemblyUnavailableFor++;
      continue;
    }
    assembly += (l.assemblyCostCents ?? zone.assembly_base_cents) * l.quantity;
  }
  if (assemblyUnavailableFor) notes.push("Algún producto no tiene servicio de montaje disponible.");

  return {
    ok: true,
    zoneId: zone.id,
    zoneName: zone.name,
    shippingCents: shipping,
    upstairsCents: upstairs,
    assemblyCents: assembly,
    totalCents: shipping + upstairs + assembly,
    freeShippingApplied,
    leadDaysMin: zone.lead_days_min,
    leadDaysMax: zone.lead_days_max,
    assemblyUnavailableFor,
    notes,
  };
}
