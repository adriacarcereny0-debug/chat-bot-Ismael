import Papa from "papaparse";
import { db } from "@/lib/db";
import { requireAction } from "@/server/auth";
import { audit } from "@/server/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Exportaciones CSV de la empresa (sólo administradores; queda registrado en auditoría). */
export async function GET(_: Request, { params }: { params: Promise<{ entity: string }> }) {
  let ctx;
  try {
    ctx = await requireAction("admin");
  } catch {
    return new Response("No autorizado", { status: 403 });
  }
  const { entity } = await params;
  const sql = db();
  let rows: Record<string, unknown>[];
  if (entity === "customers") {
    rows = (await sql`select c.wa_id as telefono, coalesce(c.name, c.profile_name) as nombre, c.email, c.stage as etapa, c.intent_score as intencion,
        array_to_string(c.tags, '|') as etiquetas, case when c.marketing_opt_in then 'sí' else 'no' end as consentimiento_comercial,
        to_char(c.opted_out_at, 'YYYY-MM-DD') as baja, to_char(c.created_at, 'YYYY-MM-DD') as alta, to_char(c.last_contact_at, 'YYYY-MM-DD HH24:MI') as ultimo_contacto
      from customers c where c.org_id = ${ctx.orgId} and c.erased_at is null and not c.is_sandbox order by c.created_at`) as never;
  } else if (entity === "orders") {
    rows = (await sql`select o.number as pedido, to_char(o.created_at, 'YYYY-MM-DD HH24:MI') as fecha, coalesce(c.name, c.profile_name, c.wa_id) as cliente,
        o.status as estado, o.payment_status as cobro, to_char(o.subtotal_cents / 100.0, 'FM999999990.00') as subtotal,
        to_char(o.discount_cents / 100.0, 'FM999999990.00') as descuento, to_char(o.shipping_cents / 100.0, 'FM999999990.00') as envio,
        to_char(o.assembly_cents / 100.0, 'FM999999990.00') as montaje, to_char(o.total_cents / 100.0, 'FM999999990.00') as total,
        o.delivery_type as entrega, to_char(o.delivery_date, 'YYYY-MM-DD') as fecha_entrega, case when o.created_by_ai then 'sí' else 'no' end as creado_por_ia,
        (select string_agg(i.number, '|') from invoices i where i.order_id = o.id) as facturas
      from orders o join customers c on c.id = o.customer_id where o.org_id = ${ctx.orgId} order by o.created_at`) as never;
  } else return new Response("No encontrado", { status: 404 });
  await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "data.exported", entity, data: { rows: rows.length } });
  return new Response("﻿" + Papa.unparse(rows, { delimiter: ";" }), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${entity}-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
  });
}
