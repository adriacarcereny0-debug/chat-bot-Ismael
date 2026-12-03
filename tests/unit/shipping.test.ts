import { describe, expect, it } from "vitest";
import { findZone, normalizePostalCode, postalCodeMatches, quoteShipping, type ShippingZone } from "@/domain/logistics/shipping";

const zone = (o: Partial<ShippingZone>): ShippingZone => ({
  id: "z", name: "Z", postal_codes: ["28"], base_cost_cents: 3500, per_extra_item_cents: 1000, free_above_cents: 90000, upstairs_cost_cents: 2000,
  per_floor_no_elevator_cents: 1000, max_floors_no_elevator: 4, assembly_base_cents: 3000, lead_days_min: 3, lead_days_max: 6, active: true, ...o,
} as ShippingZone);

describe("logística", () => {
  it("normaliza y compara códigos postales (prefijo, rango, comodín)", () => {
    expect(normalizePostalCode(" 28 013 ")).toBe("28013");
    expect(normalizePostalCode("abc")).toBeNull();
    expect(postalCodeMatches("28013", "28")).toBe(true);
    expect(postalCodeMatches("28013", "28001-28080")).toBe(true);
    expect(postalCodeMatches("28100", "28001-28080")).toBe(false);
    expect(postalCodeMatches("08001", "*")).toBe(true);
  });

  it("elige la zona más específica", () => {
    const z = findZone("28013", [zone({ id: "a", postal_codes: ["28"] }), zone({ id: "b", postal_codes: ["28001-28080"] })]);
    expect(z?.id).toBe("b");
  });

  const lines = [{ quantity: 2, productShippingCents: null, assemblyAvailable: true, assemblyCostCents: null }];
  it("portes por bulto, gratis por importe y sin cobertura", () => {
    const q = quoteShipping({ postalCode: "28013", deliveryType: "street", lines, subtotalCents: 50000, assembly: false } as never, [zone({})]);
    expect(q.ok && q.shippingCents).toBe(4500);
    const free = quoteShipping({ postalCode: "28013", deliveryType: "street", lines, subtotalCents: 95000, assembly: false } as never, [zone({})]);
    expect(free.ok && free.freeShippingApplied).toBe(true);
    const none = quoteShipping({ postalCode: "41001", deliveryType: "street", lines, subtotalCents: 1, assembly: false } as never, [zone({})]);
    expect(none.ok).toBe(false);
  });

  it("subida a domicilio: pregunta planta y ascensor y limita plantas sin ascensor", () => {
    const base = { postalCode: "28013", deliveryType: "upstairs", lines, subtotalCents: 1000, assembly: false };
    expect(quoteShipping({ ...base } as never, [zone({})])).toMatchObject({ ok: false, reason: "needs_floor" });
    expect(quoteShipping({ ...base, floor: 2 } as never, [zone({})])).toMatchObject({ ok: false, reason: "needs_elevator_info" });
    expect(quoteShipping({ ...base, floor: 6, hasElevator: false } as never, [zone({})])).toMatchObject({ ok: false, reason: "too_many_floors" });
    const ok = quoteShipping({ ...base, floor: 2, hasElevator: false } as never, [zone({})]);
    expect(ok.ok && ok.upstairsCents).toBe(2000 + 2 * 1000);
    const lift = quoteShipping({ ...base, floor: 7, hasElevator: true } as never, [zone({})]);
    expect(lift.ok && lift.upstairsCents).toBe(2000);
  });

  it("recogida en tienda sin coste", () => {
    const q = quoteShipping({ postalCode: "", deliveryType: "pickup", lines, subtotalCents: 1, assembly: false } as never, []);
    expect(q.ok && q.totalCents).toBe(0);
  });
});
