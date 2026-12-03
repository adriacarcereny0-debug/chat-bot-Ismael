import { describe, expect, it } from "vitest";
import { finalUnitPrices, offerMatches, type PricedLine, type StoredOffer } from "@/domain/sales/pricing";
import type { NegotiationSettings } from "@/domain/negotiation/engine";

const settings: NegotiationSettings = { enabled: true, globalMaxDiscountPct: 10, quantityTiers: [], bundleRules: [], maxConcessions: 2 };
const line = { key: "p1", product: { name: "Sofá" }, variantId: null, variantName: null, quantity: 1, listUnitCents: 50000, unitCents: 50000, categorySlug: null, minUnitCents: 45000, maxDiscountPct: null, available: true, stock: 3 } as unknown as PricedLine;
const future = new Date(Date.now() + 3600_000).toISOString();

describe("precio final de líneas", () => {
  it("una oferta de la IA nunca baja del mínimo aunque se haya manipulado el estado", () => {
    const offer: StoredOffer = { items: [{ key: "p1", quantity: 1 }], unitPrices: { p1: 30000 }, totalCents: 30000, expiresAt: future };
    expect(finalUnitPrices([line], settings, offer).units.p1).toBe(45000);
  });
  it("un precio autorizado por una persona sí puede quedar por debajo del mínimo", () => {
    const offer: StoredOffer = { items: [{ key: "p1", quantity: 1 }], unitPrices: { p1: 42000 }, totalCents: 42000, expiresAt: future, approvedBy: "u1" };
    expect(finalUnitPrices([line], settings, offer).units.p1).toBe(42000);
  });
  it("la oferta caduca o deja de aplicar si cambian las cantidades", () => {
    const offer: StoredOffer = { items: [{ key: "p1", quantity: 1 }], unitPrices: { p1: 47000 }, totalCents: 47000, expiresAt: new Date(Date.now() - 1000).toISOString() };
    expect(offerMatches(offer, [line])).toBe(false);
    expect(offerMatches({ ...offer, expiresAt: future }, [{ ...line, quantity: 2 }])).toBe(false);
    expect(finalUnitPrices([line], settings, offer).units.p1).toBe(50000);
  });
  it("nunca sube el precio por encima del vigente", () => {
    const offer: StoredOffer = { items: [{ key: "p1", quantity: 1 }], unitPrices: { p1: 60000 }, totalCents: 60000, expiresAt: future, approvedBy: "u1" };
    expect(finalUnitPrices([line], settings, offer).units.p1).toBe(50000);
  });
});
