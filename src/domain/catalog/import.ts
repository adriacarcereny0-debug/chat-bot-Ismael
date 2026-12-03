import Papa from "papaparse";
import ExcelJS from "exceljs";
import { z } from "zod";
import { db } from "@/lib/db";
import { toCents } from "@/lib/money";
import { normalize, slugify } from "@/lib/text";

/**
 * Importación de catálogo desde CSV / Excel y sincronización vía API.
 * Cabeceras admitidas (español o inglés, sin importar mayúsculas/tildes):
 * nombre, referencia, categoria, descripcion, precio, precio_oferta, stock,
 * colores, materiales, ancho, largo, alto, medidas, plazo_min, plazo_max,
 * transporte, montaje, coste_montaje, garantia_meses, relacionados,
 * imagenes, videos, coste, precio_minimo, descuento_max, activo,
 * referencia_padre + variante (filas de variante).
 */

const ALIASES: Record<string, string> = {
  name: "nombre", nombre: "nombre", producto: "nombre",
  reference: "referencia", ref: "referencia", referencia: "referencia", sku: "referencia",
  category: "categoria", categoria: "categoria",
  description: "descripcion", descripcion: "descripcion",
  price: "precio", precio: "precio", pvp: "precio",
  sale_price: "precio_oferta", precio_oferta: "precio_oferta", oferta: "precio_oferta",
  stock: "stock", existencias: "stock",
  colors: "colores", colores: "colores", color: "colores",
  materials: "materiales", materiales: "materiales", material: "materiales",
  width: "ancho", ancho: "ancho", length: "largo", largo: "largo", fondo: "largo", height: "alto", alto: "alto",
  dimensions: "medidas", medidas: "medidas",
  plazo_min: "plazo_min", plazo_max: "plazo_max", plazo_entrega: "plazo_max",
  shipping: "transporte", transporte: "transporte", portes: "transporte",
  assembly: "montaje", montaje: "montaje", coste_montaje: "coste_montaje",
  warranty: "garantia_meses", garantia: "garantia_meses", garantia_meses: "garantia_meses",
  related: "relacionados", relacionados: "relacionados",
  images: "imagenes", imagenes: "imagenes", fotos: "imagenes", videos: "videos",
  cost: "coste", coste: "coste",
  min_price: "precio_minimo", precio_minimo: "precio_minimo",
  max_discount: "descuento_max", descuento_max: "descuento_max",
  active: "activo", activo: "activo",
  parent_reference: "referencia_padre", referencia_padre: "referencia_padre",
  variant: "variante", variante: "variante",
};

export type RawRow = Record<string, unknown>;

export function canonicalHeader(h: string): string | null {
  const k = normalize(h).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return ALIASES[k] ?? null;
}

const list = (v: unknown) =>
  String(v ?? "")
    .split(/[|;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
const num = (v: unknown) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const bool = (v: unknown, def: boolean) => {
  const s = normalize(String(v ?? ""));
  if (!s) return def;
  return ["si", "sí", "s", "yes", "y", "true", "1", "x"].includes(s);
};

export const importRowSchema = z.object({
  nombre: z.string().min(1, "nombre obligatorio"),
  referencia: z.string().min(1, "referencia obligatoria"),
  precio: z.number().int().nonnegative(),
});

export interface ImportReport {
  created: number;
  updated: number;
  variants: number;
  errors: { row: number; message: string }[];
}

export async function parseFile(buffer: Buffer, filename: string): Promise<RawRow[]> {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const text = buffer.toString("utf8").replace(/^﻿/, "");
    const res = Papa.parse<RawRow>(text, { header: true, skipEmptyLines: true, delimitersToGuess: [",", ";", "\t", "|"] });
    return res.data;
  }
  if (lower.endsWith(".xlsx")) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) return [];
    const headers: string[] = [];
    ws.getRow(1).eachCell((cell, col) => (headers[col] = String(cell.text ?? "").trim()));
    const rows: RawRow[] = [];
    ws.eachRow((row, idx) => {
      if (idx === 1) return;
      const r: RawRow = {};
      row.eachCell({ includeEmpty: false }, (cell, col) => {
        if (headers[col]) r[headers[col]] = cell.text;
      });
      if (Object.keys(r).length) rows.push(r);
    });
    return rows;
  }
  throw new Error("Formato no soportado: use .csv o .xlsx");
}

export function canonicalize(rows: RawRow[]): RawRow[] {
  return rows.map((r) => {
    const out: RawRow = {};
    for (const [k, v] of Object.entries(r)) {
      const c = canonicalHeader(k);
      if (c) out[c] = typeof v === "string" ? v.trim() : v;
    }
    return out;
  });
}

export async function importProducts(orgId: string, rawRows: RawRow[], opts: { source?: string } = {}): Promise<ImportReport> {
  const rows = canonicalize(rawRows);
  const report: ImportReport = { created: 0, updated: 0, variants: 0, errors: [] };
  const sql = db();
  const categories = await sql`select id, slug, name, synonyms from categories where org_id = ${orgId}`;
  const catBy = (name: string) => {
    const s = slugify(name);
    const nn = normalize(name);
    return categories.find((c) => c.slug === s || normalize(c.name) === nn || (c.synonyms as string[]).includes(nn));
  };

  const productRows = rows.map((r, i) => ({ r, line: i + 2 })).filter(({ r }) => !r.referencia_padre);
  const variantRows = rows.map((r, i) => ({ r, line: i + 2 })).filter(({ r }) => r.referencia_padre);
  const relationsToSet: { ref: string; related: string[] }[] = [];

  for (const { r, line } of productRows) {
    const precio = toCents(r.precio as string);
    const check = importRowSchema.safeParse({ nombre: String(r.nombre ?? ""), referencia: String(r.referencia ?? ""), precio });
    if (!check.success) {
      report.errors.push({ row: line, message: check.error.issues.map((i) => i.message).join(", ") });
      continue;
    }
    try {
      let categoryId: string | null = null;
      if (r.categoria) {
        let c = catBy(String(r.categoria));
        if (!c) {
          const [created] = await sql`insert into categories(org_id, name, slug) values (${orgId}, ${String(r.categoria)}, ${slugify(String(r.categoria))}) returning id, slug, name, synonyms`;
          categories.push(created);
          c = created;
        }
        categoryId = c!.id as string;
      }
      const sale = toCents(r.precio_oferta as string);
      const values = {
        org_id: orgId,
        category_id: categoryId,
        name: String(r.nombre),
        reference: String(r.referencia),
        description: String(r.descripcion ?? ""),
        price_cents: precio!,
        sale_price_cents: sale && sale < precio! ? sale : null,
        stock: Math.trunc(num(r.stock) ?? 0),
        colors: list(r.colores),
        materials: list(r.materiales),
        width_cm: num(r.ancho),
        length_cm: num(r.largo),
        height_cm: num(r.alto),
        dimensions_text: r.medidas ? String(r.medidas) : null,
        delivery_days_min: num(r.plazo_min),
        delivery_days_max: num(r.plazo_max),
        shipping_cost_cents: toCents(r.transporte as string),
        assembly_available: bool(r.montaje, false),
        assembly_cost_cents: toCents(r.coste_montaje as string),
        warranty_months: num(r.garantia_meses),
        active: bool(r.activo, true),
        external_source: opts.source ?? null,
      };
      const [row] = await sql`
        insert into products ${sql(values)}
        on conflict (org_id, reference) do update set
          category_id = excluded.category_id, name = excluded.name, description = excluded.description,
          price_cents = excluded.price_cents, sale_price_cents = excluded.sale_price_cents, stock = excluded.stock,
          colors = excluded.colors, materials = excluded.materials, width_cm = excluded.width_cm, length_cm = excluded.length_cm,
          height_cm = excluded.height_cm, dimensions_text = excluded.dimensions_text, delivery_days_min = excluded.delivery_days_min,
          delivery_days_max = excluded.delivery_days_max, shipping_cost_cents = excluded.shipping_cost_cents,
          assembly_available = excluded.assembly_available, assembly_cost_cents = excluded.assembly_cost_cents,
          warranty_months = excluded.warranty_months, active = excluded.active, deleted_at = null
        returning id, (xmax = 0) as inserted`;
      if (row.inserted) report.created++;
      else report.updated++;

      const cost = toCents(r.coste as string);
      const minPrice = toCents(r.precio_minimo as string);
      const maxDisc = num(r.descuento_max);
      if (cost !== null || minPrice !== null || maxDisc !== null) {
        await sql`insert into product_private(product_id, org_id, cost_cents, min_price_cents, max_discount_pct)
          values (${row.id}, ${orgId}, ${cost}, ${minPrice}, ${maxDisc})
          on conflict (product_id) do update set cost_cents = excluded.cost_cents, min_price_cents = excluded.min_price_cents,
            max_discount_pct = excluded.max_discount_pct, updated_at = now()`;
      }
      const media = [...list(r.imagenes).map((u) => ({ kind: "image", url: u })), ...list(r.videos).map((u) => ({ kind: "video", url: u }))].filter((m) =>
        /^https:\/\//i.test(m.url),
      );
      if (media.length) {
        await sql`delete from product_media where product_id = ${row.id} and storage_path is null`;
        for (const [i, m] of media.entries()) {
          await sql`insert into product_media(org_id, product_id, kind, url, sort) values (${orgId}, ${row.id}, ${m.kind}, ${m.url}, ${i})`;
        }
      }
      if (r.relacionados) relationsToSet.push({ ref: String(r.referencia), related: list(r.relacionados) });
    } catch (e) {
      report.errors.push({ row: line, message: (e as Error).message });
    }
  }

  for (const { r, line } of variantRows) {
    try {
      const [parent] = await sql`select id from products where org_id = ${orgId} and reference = ${String(r.referencia_padre)}`;
      if (!parent) throw new Error(`No existe el producto padre ${String(r.referencia_padre)}`);
      const name = String(r.variante ?? r.nombre ?? "").trim();
      if (!name) throw new Error("variante sin nombre");
      const sku = r.referencia ? String(r.referencia) : null;
      const existing = sku ? await sql`select id from product_variants where product_id = ${parent.id} and sku = ${sku}` : await sql`select id from product_variants where product_id = ${parent.id} and name = ${name}`;
      const v = {
        org_id: orgId,
        product_id: parent.id,
        name,
        sku,
        color: list(r.colores)[0] ?? null,
        width_cm: num(r.ancho),
        length_cm: num(r.largo),
        height_cm: num(r.alto),
        price_cents: toCents(r.precio as string),
        sale_price_cents: toCents(r.precio_oferta as string),
        stock: Math.trunc(num(r.stock) ?? 0),
      };
      if (existing.length) await sql`update product_variants set ${sql(v)} where id = ${existing[0].id}`;
      else await sql`insert into product_variants ${sql(v)}`;
      report.variants++;
    } catch (e) {
      report.errors.push({ row: line, message: (e as Error).message });
    }
  }

  for (const rel of relationsToSet) {
    await sql`
      insert into product_relations(org_id, product_id, related_id, kind)
      select ${orgId}, a.id, b.id, 'related' from products a, products b
      where a.org_id = ${orgId} and b.org_id = ${orgId} and a.reference = ${rel.ref} and b.reference = any(${rel.related}) and a.id <> b.id
      on conflict do nothing`;
  }
  return report;
}
