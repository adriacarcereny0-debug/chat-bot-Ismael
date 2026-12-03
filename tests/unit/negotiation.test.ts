import { describe, expect, it } from "vitest";
import { negotiate, automaticDiscountPct, type NegotiationItem, type NegotiationSettings } from "@/domain/negotiation/engine";

const settings: NegotiationSettings = { enabled: true, globalMaxDiscountPct: 10, quantityTiers: [{ min_qty: 3, discount_pct: 5 }], bundleRules: [{ name: "Descanso", category_slugs: ["canapes", "colchones"], discount_pct: 4 }], maxConcessions: 2 };
const canape: NegotiationItem = { key: "c", name: "Canapé", categorySlug: "canapes", quantity: 1, unitPriceCents: 30000, minUnitPriceCents: 27500, maxDiscountPct: null };
const colchon: NegotiationItem = { key: "m", name: "Colchón", categorySlug: "colchones", quantity: 1, unitPriceCents: 40000, minUnitPriceCents: null, maxDiscountPct: 5 };

describe("motor de negociación", () => {
  it("nunca baja del precio mínimo, por mucho que se pida", () => {
    for (const requested of [1, 100, 200, 270]) {
      const r = negotiate({ items: [canape], settings, concessionsSoFar: 0, previousOfferTotalCents: null, requestedTotalCents: requested * 100 });
      expect(r.offerTotalCents).toBeGreaterThanOrEqual(27500);
      expect(r.decision).toBe("escalate");
    }
  });

  it("respeta el % máximo por producto aunque no haya precio mínimo", () => {
    const r = negotiate({ items: [colchon], settings, concessionsSoFar: 1, previousOfferTotalCents: null, requestedDiscountPct: 50 });
    expect(r.offerTotalCents).toBe(38000);
    expect(r.decision).toBe("escalate");
  });

  it("agotadas las concesiones no se rebaja más", () => {
    const r = negotiate({ items: [colchon], settings, concessionsSoFar: 2, previousOfferTotalCents: 38000, requestedDiscountPct: 50 });
    expect(r.offerTotalCents).toBe(38000);
  });

  it("concesiones escalonadas: primero la mitad del margen y después el resto", () => {
    const r1 = negotiate({ items: [canape], settings, concessionsSoFar: 0, previousOfferTotalCents: null });
    expect(r1.decision).toBe("counter");
    expect(r1.offerTotalCents).toBe(28750);
    const r2 = negotiate({ items: [canape], settings, concessionsSoFar: r1.concessionsUsed, previousOfferTotalCents: r1.offerTotalCents });
    expect(r2.offerTotalCents).toBe(27500);
    expect(r2.decision).toBe("final_offer");
    const r3 = negotiate({ items: [canape], settings, concessionsSoFar: r2.concessionsUsed, previousOfferTotalCents: r2.offerTotalCents });
    expect(r3.offerTotalCents).toBe(27500);
    expect(r3.decision).toBe("final_offer");
  });

  it("acepta peticiones razonables dentro del margen", () => {
    const r = negotiate({ items: [canape], settings, concessionsSoFar: 0, previousOfferTotalCents: null, requestedTotalCents: 29000 });
    expect(r.decision).toBe("accept");
    expect(r.offerTotalCents).toBe(29000);
  });

  it("descuentos automáticos por cantidad y por pack", () => {
    expect(automaticDiscountPct([{ ...canape, quantity: 3 }], settings).pct).toBe(5);
    expect(automaticDiscountPct([canape, colchon], settings).pct).toBe(4);
    const r = negotiate({ items: [canape, colchon], settings: { ...settings, enabled: false }, concessionsSoFar: 0, previousOfferTotalCents: null });
    expect(r.decision).toBe("no_negotiation");
    expect(r.automaticDiscountCents).toBe(Math.round(70000 * 0.04));
  });

  it("los descuentos automáticos también respetan el mínimo", () => {
    const tight = { ...canape, minUnitPriceCents: 29900, quantity: 3 };
    const r = negotiate({ items: [tight], settings: { ...settings, enabled: false }, concessionsSoFar: 0, previousOfferTotalCents: null });
    expect(r.offerTotalCents).toBe(29900 * 3);
  });

  it("con negociación desactivada nunca hay contraofertas", () => {
    const r = negotiate({ items: [canape], settings: { ...settings, enabled: false }, concessionsSoFar: 0, previousOfferTotalCents: null, requestedTotalCents: 28000 });
    expect(r.decision).toBe("no_negotiation");
    expect(r.offerTotalCents).toBe(30000);
  });
});
