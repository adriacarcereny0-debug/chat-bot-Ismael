import Papa from "papaparse";
import { db } from "@/lib/db";
import { requireAction } from "@/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Exporta el catálogo en el mismo formato que acepta la importación (incluye datos privados: sólo responsables). */
export async function GET() {
  let ctx;
  try {
    ctx = await requireAction("manager");
  } catch {
    return new Response("No autorizado", { status: 403 });
  }
  const rows = await db()`
    select p.reference as referencia, p.name as nombre, c.name as categoria, p.description as descripcion,
      to_char(p.price_cents / 100.0, 'FM999999990.00') as precio, to_char(p.sale_price_cents / 100.0, 'FM999999990.00') as precio_oferta,
      p.stock, p.width_cm as ancho, p.length_cm as largo, p.height_cm as alto, p.dimensions_text as medidas,
      array_to_string(p.colors, '|') as colores, array_to_string(p.materials, '|') as materiales,
      p.delivery_days_min as plazo_min, p.delivery_days_max as plazo_max, p.warranty_months as garantia_meses,
      to_char(p.shipping_cost_cents / 100.0, 'FM999999990.00') as transporte, case when p.assembly_available then 'sí' else 'no' end as montaje,
      to_char(p.assembly_cost_cents / 100.0, 'FM999999990.00') as coste_montaje,
      (select string_agg(m.url, '|' order by m.sort) from product_media m where m.product_id = p.id and m.url is not null and m.kind = 'image') as imagenes,
      to_char(pp.min_price_cents / 100.0, 'FM999999990.00') as precio_minimo, pp.max_discount_pct as descuento_max,
      to_char(pp.cost_cents / 100.0, 'FM999999990.00') as coste, case when p.active then 'sí' else 'no' end as activo
    from products p left join categories c on c.id = p.category_id left join product_private pp on pp.product_id = p.id
    where p.org_id = ${ctx.orgId} and p.deleted_at is null order by p.reference`;
  const csv = Papa.unparse(rows as unknown as Record<string, unknown>[], { delimiter: ";" });
  return new Response("﻿" + csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="catalogo-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
  });
}
