import { z } from "zod";
import { db } from "@/lib/db";
import { authenticateApiKey } from "@/server/api-keys";
import { importProducts } from "@/domain/catalog/import";
import { audit } from "@/server/audit";
import { rateLimit } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * API de sincronización de catálogo (tienda online / ERP).
 * Autenticación: Authorization: Bearer mb_xxx (clave creada en Ajustes → Integraciones).
 * POST: upsert por referencia de hasta 500 productos. GET: listado paginado.
 */
const productSchema = z.object({
  reference: z.string().min(1),
  name: z.string().min(1),
  category: z.string().optional(),
  description: z.string().optional(),
  price: z.number().nonnegative(),
  sale_price: z.number().nonnegative().nullable().optional(),
  stock: z.number().int().optional(),
  colors: z.array(z.string()).optional(),
  materials: z.array(z.string()).optional(),
  width_cm: z.number().optional(),
  length_cm: z.number().optional(),
  height_cm: z.number().optional(),
  dimensions: z.string().optional(),
  delivery_days_min: z.number().int().optional(),
  delivery_days_max: z.number().int().optional(),
  shipping_cost: z.number().optional(),
  assembly: z.boolean().optional(),
  assembly_cost: z.number().optional(),
  warranty_months: z.number().int().optional(),
  images: z.array(z.string().url()).optional(),
  videos: z.array(z.string().url()).optional(),
  related: z.array(z.string()).optional(),
  cost: z.number().optional(),
  min_price: z.number().optional(),
  max_discount: z.number().optional(),
  active: z.boolean().optional(),
  external_id: z.string().optional(),
});

export async function POST(req: Request) {
  const auth = await authenticateApiKey(req, "catalog:write");
  if (!auth) return Response.json({ error: "No autorizado" }, { status: 401 });
  if (!(await rateLimit(`api:${auth.keyId}`, 60, 60))) return Response.json({ error: "Demasiadas peticiones" }, { status: 429 });
  const body = await req.json().catch(() => null);
  const parsed = z.object({ products: z.array(productSchema).min(1).max(500) }).safeParse(body);
  if (!parsed.success) return Response.json({ error: "Datos no válidos", issues: parsed.error.issues.slice(0, 20) }, { status: 400 });
  const rows = parsed.data.products.map((p) => ({
    ...p,
    price: String(p.price),
    sale_price: p.sale_price == null ? "" : String(p.sale_price),
    colors: p.colors?.join("|"),
    materials: p.materials?.join("|"),
    width: p.width_cm,
    length: p.length_cm,
    height: p.height_cm,
    plazo_min: p.delivery_days_min,
    plazo_max: p.delivery_days_max,
    shipping: p.shipping_cost == null ? "" : String(p.shipping_cost),
    assembly: p.assembly ? "si" : "no",
    coste_montaje: p.assembly_cost == null ? "" : String(p.assembly_cost),
    warranty: p.warranty_months,
    images: p.images?.join("|"),
    videos: p.videos?.join("|"),
    related: p.related?.join("|"),
    cost: p.cost == null ? "" : String(p.cost),
    min_price: p.min_price == null ? "" : String(p.min_price),
    max_discount: p.max_discount,
    active: p.active === false ? "no" : "si",
  }));
  const report = await importProducts(auth.orgId, rows, { source: "api" });
  await audit({ orgId: auth.orgId, actorType: "api", actorId: null, action: "catalog.sync", data: { ...report, errors: report.errors.length } });
  return Response.json(report);
}

export async function GET(req: Request) {
  const auth = await authenticateApiKey(req, "catalog:read");
  if (!auth) return Response.json({ error: "No autorizado" }, { status: 401 });
  const url = new URL(req.url);
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1));
  const rows = await db()`select id, reference, name, price_cents, sale_price_cents, stock, active, updated_at from products
    where org_id = ${auth.orgId} and deleted_at is null order by reference limit 100 offset ${(page - 1) * 100}`;
  return Response.json({ page, products: rows });
}
