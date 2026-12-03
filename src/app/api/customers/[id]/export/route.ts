import { db } from "@/lib/db";
import { requireAction, AuthError, clientIp } from "@/server/auth";
import { audit } from "@/server/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Derecho de acceso y portabilidad (RGPD arts. 15 y 20): exporta todos los datos del cliente en JSON. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  let ctx;
  try {
    ctx = await requireAction("admin");
  } catch (e) {
    return new Response(e instanceof AuthError ? e.message : "No autorizado", { status: 403 });
  }
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("No encontrado", { status: 404 });
  const sql = db();
  const [customer] = await sql`select * from customers where id = ${id} and org_id = ${ctx.orgId}`;
  if (!customer) return new Response("No encontrado", { status: 404 });
  const data = {
    exportado: new Date().toISOString(),
    empresa: ctx.org.name,
    cliente: customer,
    direcciones: await sql`select * from customer_addresses where customer_id = ${id}`,
    consentimientos: await sql`select kind, granted, source, evidence, created_at from consents where customer_id = ${id} order by created_at`,
    notas: await sql`select body, created_at from customer_notes where customer_id = ${id} order by created_at`,
    mensajes: await sql`select m.direction, m.sender, m.type, m.body, m.transcript, m.created_at from messages m join conversations c on c.id = m.conversation_id
      where c.customer_id = ${id} order by m.created_at`,
    presupuestos: await sql`select number, status, total_cents, created_at from quotes where customer_id = ${id}`,
    pedidos: await sql`select o.number, o.status, o.total_cents, o.delivery_address, o.created_at,
      (select json_agg(json_build_object('nombre', i.name, 'cantidad', i.quantity, 'precio', i.unit_price_cents)) from order_items i where i.order_id = o.id) as lineas
      from orders o where o.customer_id = ${id}`,
  };
  await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "customer.exported", entity: "customer", entityId: id, ip: await clientIp() });
  return new Response(JSON.stringify(data, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="cliente-${id}.json"`, "cache-control": "no-store" },
  });
}
