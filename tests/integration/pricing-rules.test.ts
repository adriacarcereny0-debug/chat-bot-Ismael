import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db, closeDb } from "@/lib/db";
import { redis } from "@/lib/redis";
import { closeQueues } from "@/queue/queues";
import { buildQuote } from "@/domain/sales/orders";
import { resetDb, seedOrg } from "../helpers/db";

let seed: Awaited<ReturnType<typeof seedOrg>>;
afterAll(async () => {
  await closeQueues();
  await redis().quit();
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  seed = await seedOrg();
});

describe("reglas de negociación configurables", () => {
  it("portes gratis a partir de un importe: sólo los portes base, la subida se cobra", async () => {
    const items = [{ productId: seed.products.p1, quantity: 1 }];
    const before = await buildQuote(seed.orgId, items, { postalCode: "28013", deliveryType: "upstairs", floor: 2, hasElevator: true, assembly: false });
    expect(before.ok && before.quote.shipping.shippingCents).toBe(3500);
    await db()`update negotiation_settings set shipping_discount = ${db().json({ free_above_cents: 20000 } as never)} where org_id = ${seed.orgId}`;
    const after = await buildQuote(seed.orgId, items, { postalCode: "28013", deliveryType: "upstairs", floor: 2, hasElevator: true, assembly: false });
    if (!after.ok) throw new Error(after.errors.join());
    expect(after.quote.shipping.shippingCents).toBe(0);
    expect(after.quote.shippingCents).toBe(after.quote.shipping.upstairsCents);
    expect(after.quote.automaticReasons).toContain("Portes gratis por importe de compra");
  });
  it("por debajo del umbral se cobran los portes", async () => {
    await db()`update negotiation_settings set shipping_discount = ${db().json({ free_above_cents: 100000 } as never)} where org_id = ${seed.orgId}`;
    const q = await buildQuote(seed.orgId, [{ productId: seed.products.p1, quantity: 1 }], { postalCode: "28013", deliveryType: "street", assembly: false });
    expect(q.ok && q.quote.shippingCents).toBe(3500);
  });
});
