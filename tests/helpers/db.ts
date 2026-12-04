import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { redis } from "@/lib/redis";

export async function resetDb() {
  const sql = db();
  const tables = await sql`select tablename from pg_tables where schemaname = 'public' and tablename not in ('_migrations','plans')`;
  await sql.unsafe(`truncate ${tables.map((t) => `public."${t.tablename}"`).join(", ")} restart identity cascade`);
  if (process.env.REDIS_URL) await redis().flushdb();
}

export const PHONE_NUMBER_ID = "1111111111";

export async function seedOrg(opts: { name?: string; phoneNumberId?: string; negotiation?: boolean; directAnswers?: boolean } = {}) {
  const sql = db();
  const userId = crypto.randomUUID();
  await sql`insert into auth.users(id, email) values (${userId}, ${`owner-${userId.slice(0, 6)}@test.dev`})`;
  const [{ id: orgId }] = await sql`select public.create_organization(${opts.name ?? "Muebles Test"}, ${`muebles-${userId.slice(0, 8)}`}, ${userId}) as id`;
  await sql`update organizations set store_address = 'Calle Mayor 1, Madrid' where id = ${orgId}`;
  const [acc] = await sql`insert into whatsapp_accounts(org_id, waba_id, phone_number_id, display_phone, access_token_enc, status)
    values (${orgId}, 'WABA1', ${opts.phoneNumberId ?? PHONE_NUMBER_ID}, '+34 600 000 000', ${encrypt("EAAtoken")}, 'connected') returning id`;
  await sql`update ai_settings set aggregation_window_seconds = 2, direct_answers = ${opts.directAnswers ?? false} where org_id = ${orgId}`;
  await sql`update organizations set test_mode = false where id = ${orgId}`;
  await sql`update negotiation_settings set enabled = ${opts.negotiation ?? true}, global_max_discount_pct = 10, max_concessions = 2,
    quantity_tiers = '[{"min_qty":3,"discount_pct":5}]', bundle_rules = '[{"name":"Descanso","category_slugs":["canapes","colchones"],"discount_pct":4}]' where org_id = ${orgId}`;
  const cat = async (slug: string) => (await sql`select id from categories where org_id = ${orgId} and slug = ${slug}`)[0].id as string;
  const canapes = await cat("canapes");
  const colchones = await cat("colchones");
  const sofas = await cat("sofas");

  const ins = async (p: Record<string, unknown>, priv?: { min?: number; cost?: number }) => {
    const [r] = await sql`insert into products ${sql({ org_id: orgId, ...p } as never)} returning id`;
    if (priv) await sql`insert into product_private(product_id, org_id, min_price_cents, cost_cents) values (${r.id}, ${orgId}, ${priv.min ?? null}, ${priv.cost ?? null})`;
    await sql`insert into product_media(org_id, product_id, kind, url, sort) values (${orgId}, ${r.id}, 'image', ${`https://cdn.test/${p.reference}.jpg`}, 0)`;
    return r.id as string;
  };
  const p1 = await ins({ category_id: canapes, name: "Canapé abatible Roble", reference: "CAN-150-R", price_cents: 27900, stock: 5, width_cm: 150, length_cm: 190, height_cm: 30, colors: ["roble", "blanco"], materials: ["madera"], assembly_available: true, assembly_cost_cents: 2500, warranty_months: 36, delivery_days_min: 5, delivery_days_max: 7 }, { min: 25000, cost: 15000 });
  const p2 = await ins({ category_id: canapes, name: "Canapé Premium Gran Capacidad", reference: "CAN-150-P", price_cents: 39900, stock: 2, width_cm: 150, length_cm: 190, colors: ["gris"], materials: ["tela"] }, { min: 36000 });
  const p3 = await ins({ category_id: canapes, name: "Canapé Básico 135", reference: "CAN-135-B", price_cents: 19900, stock: 3, width_cm: 135, length_cm: 190 }, { min: 18000 });
  const p4 = await ins({ category_id: canapes, name: "Canapé Oferta 150", reference: "CAN-150-O", price_cents: 32900, sale_price_cents: 28900, stock: 0, width_cm: 150, length_cm: 190 }, { min: 27000 });
  const p5 = await ins({ category_id: colchones, name: "Colchón Viscoelástico Confort", reference: "COL-150-V", price_cents: 34900, stock: 10, width_cm: 150, length_cm: 190, materials: ["viscoelastica"] }, { min: 31000 });
  const p6 = await ins({ category_id: sofas, name: "Sofá 3 plazas Nórdico", reference: "SOF-3-N", price_cents: 59900, stock: 1, colors: ["gris", "beige"], materials: ["tela"] }, { min: 54000 });

  await sql`insert into shipping_zones(org_id, name, postal_codes, base_cost_cents, per_extra_item_cents, free_above_cents, upstairs_cost_cents, per_floor_no_elevator_cents, max_floors_no_elevator, assembly_base_cents, lead_days_min, lead_days_max)
    values (${orgId}, 'Madrid capital', ${["28001-28080"]}, 3500, 1000, 90000, 2000, 1000, 4, 3000, 3, 6),
           (${orgId}, 'Comunidad de Madrid', ${["28"]}, 5500, 1500, null, 2500, 1200, 3, 3500, 4, 8)`;
  const [zone] = await sql`select id from shipping_zones where org_id = ${orgId} and name = 'Madrid capital'`;
  await sql`insert into delivery_slots(org_id, zone_id, date, start_time, end_time, capacity) values
    (${orgId}, ${zone.id}, current_date + 5, '09:00', '14:00', 2),
    (${orgId}, ${zone.id}, current_date + 6, '15:00', '20:00', 1),
    (${orgId}, ${zone.id}, current_date + 1, '09:00', '14:00', 5)`;
  return { orgId, userId, accountId: acc.id as string, products: { p1, p2, p3, p4, p5, p6 } };
}
