/**
 * Datos de DEMOSTRACIÓN para desarrollo local. Se niega a ejecutarse en producción.
 * Uso: DATABASE_URL=... DEV_AUTH_BYPASS_EMAIL=tu@email npm run db:seed-demo
 */
import postgres from "postgres";
import { encrypt } from "../src/lib/crypto";

if (process.env.NODE_ENV === "production") {
  console.error("seed-demo no se puede ejecutar en producción.");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
const email = process.env.DEV_AUTH_BYPASS_EMAIL ?? "demo@mueblebot.local";
if (!url) throw new Error("Falta DATABASE_URL");
const sql = postgres(url, { max: 1, onnotice: () => {} });

async function main() {
  const [existing] = await sql`select id from organizations where slug = 'demo-muebles'`;
  if (existing) {
    console.log("La organización de demostración ya existe.");
    return;
  }
  let [u] = await sql`select id from auth.users where email = ${email}`;
  if (!u) [u] = await sql`insert into auth.users(id, email) values (gen_random_uuid(), ${email}) returning id`;
  await sql`insert into profiles(user_id, email, full_name) values (${u.id}, ${email}, 'Usuario demo') on conflict (user_id) do nothing`;
  const [{ id: orgId }] = await sql`select public.create_organization('Muebles Demo', 'demo-muebles', ${u.id}) as id`;
  await sql`insert into platform_admins(user_id) values (${u.id}) on conflict do nothing`;
  await sql`update organizations set store_address = 'Calle Mayor 1, 28013 Madrid', store_hours_text = 'L-V 10:00-14:00 y 17:00-20:30; S 10:00-14:00' where id = ${orgId}`;
  const [acc] = await sql`insert into whatsapp_accounts(org_id, waba_id, phone_number_id, display_phone, verified_name, access_token_enc, status)
    values (${orgId}, 'DEMO_WABA', 'DEMO_PHONE_ID', '+34 600 000 000', 'Muebles Demo', ${encrypt("demo-no-valido")}, 'pending') returning id`;
  const cats = Object.fromEntries((await sql`select slug, id from categories where org_id = ${orgId}`).map((c) => [c.slug, c.id]));
  const products: [string, string, string, number, number, number | null, number | null, string[], string[]][] = [
    ["canapes", "Canapé abatible Roble 150x190", "CAN-150-R", 27900, 6, 150, 190, ["roble", "blanco"], ["madera"]],
    ["canapes", "Canapé Gran Capacidad 135x190", "CAN-135-G", 22900, 3, 135, 190, ["blanco"], ["madera"]],
    ["colchones", "Colchón Viscoelástico Confort 150x190", "COL-150-V", 34900, 10, 150, 190, [], ["viscoelastica"]],
    ["sofas", "Sofá 3 plazas Nórdico", "SOF-3-N", 59900, 2, 210, 90, ["gris", "beige"], ["tela"]],
    ["mesas", "Mesa extensible Oslo", "MES-OSLO", 24990, 4, 140, 80, ["blanco", "roble"], ["madera"]],
    ["sillas", "Silla tapizada Nora", "SIL-NORA", 6990, 24, 46, 54, ["gris", "mostaza"], ["terciopelo"]],
  ];
  const ids: string[] = [];
  for (const [cat, name, ref, price, stock, w, l, colors, materials] of products) {
    const [p] = await sql`insert into products(org_id, category_id, name, reference, price_cents, stock, width_cm, length_cm, colors, materials, delivery_days_min, delivery_days_max, assembly_available, warranty_months, description)
      values (${orgId}, ${cats[cat]}, ${name}, ${ref}, ${price}, ${stock}, ${w}, ${l}, ${colors}, ${materials}, 5, 10, true, 36, ${"Producto de demostración."}) returning id`;
    await sql`insert into product_private(product_id, org_id, min_price_cents, cost_cents) values (${p.id}, ${orgId}, ${Math.round(price * 0.9)}, ${Math.round(price * 0.55)})`;
    ids.push(p.id);
  }
  await sql`insert into shipping_zones(org_id, name, postal_codes, base_cost_cents, per_extra_item_cents, free_above_cents, upstairs_cost_cents, per_floor_no_elevator_cents, max_floors_no_elevator, assembly_base_cents, lead_days_min, lead_days_max)
    values (${orgId}, 'Madrid capital', ${["28001-28080"]}, 3500, 1000, 90000, 2000, 1000, 4, 3000, 3, 6)`;
  const convs: [string, string, string, string, string][] = [
    ["34611000001", "Laura Gómez", "interested", "auto", "Hola! busco un canapé de 150x190 por menos de 300€"],
    ["34611000002", "Javier Ruiz", "negotiating", "manual", "Si me lo dejáis en 500 me llevo el sofá hoy"],
    ["34611000003", "Marta Sanz", "high_intent", "copilot", "¿Hacéis envío a 28013 con subida a un 3º sin ascensor?"],
  ];
  for (const [wa, name, stage, mode, text] of convs) {
    const [c] = await sql`insert into customers(org_id, wa_id, profile_name, stage, last_inbound_at, last_contact_at) values (${orgId}, ${wa}, ${name}, ${stage}, now() - interval '20 minutes', now()) returning id`;
    const [cv] = await sql`insert into conversations(org_id, customer_id, whatsapp_account_id, mode, last_message_at, last_inbound_at, last_message_preview, unread_count,
        handoff_reason, priority, handoff_at)
      values (${orgId}, ${c.id}, ${acc.id}, ${mode}, now() - interval '20 minutes', now() - interval '20 minutes', ${text}, 1,
        ${mode === "manual" ? "discount_exceeded" : null}, ${mode === "manual" ? "high" : "normal"}, ${mode === "manual" ? sql`now() - interval '19 minutes'` : null}) returning id`;
    await sql`insert into messages(org_id, conversation_id, direction, sender, type, body, status, processed_at, created_at)
      values (${orgId}, ${cv.id}, 'in', 'customer', 'text', ${text}, 'received', now(), now() - interval '20 minutes')`;
    if (mode === "copilot") {
      await sql`insert into ai_drafts(org_id, conversation_id, body) values (${orgId}, ${cv.id}, 'Sí, repartimos en el 28013. La subida a un 3º sin ascensor tiene un coste adicional; ¿quieres que te calcule el total con el canapé que te interesa?')`;
    }
  }
  console.log(`Demo creada. Organización ${orgId}. Entra con DEV_AUTH_BYPASS_EMAIL=${email}`);
}

main()
  .then(() => sql.end())
  .catch(async (e) => {
    console.error(e);
    await sql.end();
    process.exit(1);
  });
