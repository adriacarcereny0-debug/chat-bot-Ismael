"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db, type Tx } from "@/lib/db";
import { uploadObject, removeObjects, storageConfigured } from "@/lib/storage";
import { slugify } from "@/lib/text";
import { audit } from "@/server/audit";
import { importProducts, parseFile } from "@/domain/catalog/import";
import { bool, eurToCents, list, num, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();
const int = (v: number | null) => (v === null ? null : Math.round(v));

/** Crear o actualizar un producto. Los datos privados (coste, mínimo) sólo los edita un responsable. */
export async function saveProduct(_: ActionState, fd: FormData): Promise<ActionState> {
  let createdId: string | null = null;
  const res = await runAction("manager", async (ctx) => {
    const id = optStr(fd, "id");
    const name = z.string().min(2, "Nombre demasiado corto").max(200).parse(str(fd, "name"));
    const reference = z.string().min(1, "Falta la referencia").max(80).parse(str(fd, "reference").toUpperCase());
    const price = eurToCents(fd, "price");
    if (price === null || price < 0) throw new UserError("Indica un precio válido.");
    const sale = eurToCents(fd, "sale_price");
    if (sale !== null && sale >= price) throw new UserError("El precio de oferta debe ser menor que el precio normal.");
    const minPrice = eurToCents(fd, "min_price");
    if (minPrice !== null && minPrice > (sale ?? price)) throw new UserError("El precio mínimo no puede superar el precio de venta.");
    const maxDiscount = num(fd, "max_discount_pct");
    if (maxDiscount !== null && (maxDiscount < 0 || maxDiscount > 90)) throw new UserError("Descuento máximo entre 0 y 90 %.");
    const dmin = int(num(fd, "delivery_days_min"));
    const dmax = int(num(fd, "delivery_days_max"));
    if (dmin !== null && dmax !== null && dmin > dmax) throw new UserError("El plazo mínimo no puede superar el máximo.");
    const category = optStr(fd, "category_id");
    const row = {
      category_id: category ? uuid.parse(category) : null,
      name,
      reference,
      description: str(fd, "description").slice(0, 5000),
      price_cents: price,
      sale_price_cents: sale,
      sale_ends_at: optStr(fd, "sale_ends_at") ? new Date(str(fd, "sale_ends_at")) : null,
      stock: int(num(fd, "stock")) ?? 0,
      allow_backorder: bool(fd, "allow_backorder"),
      colors: list(fd, "colors").map((c) => c.toLowerCase()),
      materials: list(fd, "materials").map((c) => c.toLowerCase()),
      width_cm: num(fd, "width_cm"),
      length_cm: num(fd, "length_cm"),
      height_cm: num(fd, "height_cm"),
      dimensions_text: optStr(fd, "dimensions_text"),
      delivery_days_min: dmin,
      delivery_days_max: dmax,
      shipping_cost_cents: eurToCents(fd, "shipping_cost"),
      assembly_available: bool(fd, "assembly_available"),
      assembly_cost_cents: eurToCents(fd, "assembly_cost"),
      warranty_months: int(num(fd, "warranty_months")),
      tags: list(fd, "tags").map((c) => c.toLowerCase()),
      active: bool(fd, "active"),
    };
    const sql = db();
    try {
      await sql.begin(async (tx: Tx) => {
        let pid = id;
        if (pid) {
          const r = await tx`update products set ${tx(row as never)} where id = ${uuid.parse(pid)} and org_id = ${ctx.orgId} and deleted_at is null returning id`;
          if (!r.length) throw new UserError("Producto no encontrado.");
        } else {
          [{ id: pid }] = await tx`insert into products ${tx({ ...row, org_id: ctx.orgId } as never)} returning id`;
          createdId = pid;
        }
        await tx`insert into product_private(product_id, org_id, cost_cents, min_price_cents, max_discount_pct, updated_at)
          values (${pid}, ${ctx.orgId}, ${eurToCents(fd, "cost")}, ${minPrice}, ${maxDiscount}, now())
          on conflict (product_id) do update set cost_cents = excluded.cost_cents, min_price_cents = excluded.min_price_cents,
            max_discount_pct = excluded.max_discount_pct, updated_at = now()`;
        // Relacionados por referencia
        const refs = list(fd, "related").map((r) => r.toUpperCase());
        await tx`delete from product_relations where product_id = ${pid} and kind in ('related','complement')`;
        if (refs.length) {
          await tx`insert into product_relations(org_id, product_id, related_id, kind)
            select ${ctx.orgId}, ${pid}, id, 'complement' from products where org_id = ${ctx.orgId} and reference = any(${refs}) and id <> ${pid} and deleted_at is null
            on conflict do nothing`;
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new UserError(`Ya existe un producto con la referencia ${reference}.`);
      throw e;
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: id ? "product.updated" : "product.created", entity: "product", entityId: id ?? createdId ?? undefined, data: { reference, price } });
    revalidatePath("/products");
    if (id) revalidatePath(`/products/${id}`);
    return "Producto guardado";
  });
  if (res.ok && createdId) redirect(`/products/${createdId}?created=1`);
  return res;
}

export async function productOp(_: ActionState, fd: FormData): Promise<ActionState> {
  let goTo: string | null = null;
  const res = await runAction("manager", async (ctx) => {
    const id = uuid.parse(str(fd, "id"));
    const sql = db();
    const op = str(fd, "op");
    const [p] = await sql`select * from products where id = ${id} and org_id = ${ctx.orgId} and deleted_at is null`;
    if (!p) throw new UserError("Producto no encontrado.");
    if (op === "duplicate") {
      let ref = `${p.reference}-COPIA`;
      for (let i = 2; (await sql`select 1 from products where org_id = ${ctx.orgId} and reference = ${ref}`).length; i++) ref = `${p.reference}-COPIA${i}`;
      const newId = await sql.begin(async (tx: Tx) => {
        const [n] = await tx`insert into products(org_id, category_id, name, reference, description, price_cents, sale_price_cents, sale_ends_at, stock, allow_backorder, colors, materials,
            width_cm, length_cm, height_cm, dimensions_text, delivery_days_min, delivery_days_max, shipping_cost_cents, assembly_available, assembly_cost_cents, warranty_months, tags, active)
          select org_id, category_id, name || ' (copia)', ${ref}, description, price_cents, sale_price_cents, sale_ends_at, 0, allow_backorder, colors, materials,
            width_cm, length_cm, height_cm, dimensions_text, delivery_days_min, delivery_days_max, shipping_cost_cents, assembly_available, assembly_cost_cents, warranty_months, tags, false
          from products where id = ${id} returning id`;
        await tx`insert into product_private(product_id, org_id, cost_cents, min_price_cents, max_discount_pct) select ${n.id}, org_id, cost_cents, min_price_cents, max_discount_pct from product_private where product_id = ${id}`;
        await tx`insert into product_media(org_id, product_id, kind, url, storage_path, mime_type, caption, sort) select org_id, ${n.id}, kind, url, storage_path, mime_type, caption, sort from product_media where product_id = ${id} and variant_id is null`;
        await tx`insert into product_variants(org_id, product_id, name, sku, color, width_cm, length_cm, height_cm, price_cents, sale_price_cents, stock, active)
          select org_id, ${n.id}, name, null, color, width_cm, length_cm, height_cm, price_cents, sale_price_cents, 0, active from product_variants where product_id = ${id}`;
        return n.id as string;
      });
      goTo = `/products/${newId}?duplicated=1`;
      return "Duplicado (inactivo y sin stock hasta que lo revises)";
    }
    if (op === "delete") {
      // Borrado lógico: se conserva para pedidos y presupuestos históricos
      await sql`update products set deleted_at = now(), active = false, reference = reference || '~' || extract(epoch from now())::bigint where id = ${id}`;
      await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "product.deleted", entity: "product", entityId: id });
      goTo = "/products?deleted=1";
      return "Eliminado";
    }
    if (op === "toggle") {
      await sql`update products set active = not active where id = ${id}`;
      revalidatePath("/products");
      revalidatePath(`/products/${id}`);
      return p.active ? "Producto desactivado: la IA ya no lo ofrecerá" : "Producto activado";
    }
    throw new UserError("Operación no válida.");
  });
  if (res.ok && goTo) redirect(goTo);
  return res;
}

export async function saveVariant(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const productId = uuid.parse(str(fd, "product_id"));
    const [p] = await db()`select id from products where id = ${productId} and org_id = ${ctx.orgId}`;
    if (!p) throw new UserError("Producto no encontrado.");
    const row = {
      name: z.string().min(1, "Nombre de variante obligatorio").max(120).parse(str(fd, "name")),
      sku: optStr(fd, "sku"),
      color: optStr(fd, "color")?.toLowerCase() ?? null,
      width_cm: num(fd, "width_cm"),
      length_cm: num(fd, "length_cm"),
      price_cents: eurToCents(fd, "price"),
      stock: int(num(fd, "stock")) ?? 0,
      active: !fd.has("inactive"),
    };
    const vid = optStr(fd, "variant_id");
    if (vid) await db()`update product_variants set ${db()(row as never)} where id = ${uuid.parse(vid)} and product_id = ${productId}`;
    else await db()`insert into product_variants ${db()({ ...row, org_id: ctx.orgId, product_id: productId } as never)}`;
    revalidatePath(`/products/${productId}`);
    return "Variante guardada";
  });
}

export async function deleteVariant(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const r = await db()`delete from product_variants where id = ${uuid.parse(str(fd, "variant_id"))} and org_id = ${ctx.orgId} returning product_id`;
    if (r[0]) revalidatePath(`/products/${r[0].product_id}`);
    return "Variante eliminada";
  });
}

const MEDIA_MAX = 16 * 1024 * 1024;

export async function addProductMedia(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const productId = uuid.parse(str(fd, "product_id"));
    const sql = db();
    const [p] = await sql`select id from products where id = ${productId} and org_id = ${ctx.orgId}`;
    if (!p) throw new UserError("Producto no encontrado.");
    const [{ n }] = await sql`select coalesce(max(sort), -1)::int + 1 as n from product_media where product_id = ${productId}`;
    const caption = optStr(fd, "caption");
    const files = fd.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    const url = optStr(fd, "url");
    if (!files.length && !url) throw new UserError("Sube un archivo o indica una URL.");
    let sort = n;
    if (url) {
      const u = z.string().url("URL no válida").refine((x) => x.startsWith("https://"), "La URL debe ser https").parse(url);
      const kind = /\.(mp4|mov)(\?|$)/i.test(u) ? "video" : /\.pdf(\?|$)/i.test(u) ? "document" : "image";
      await sql`insert into product_media(org_id, product_id, kind, url, caption, sort) values (${ctx.orgId}, ${productId}, ${kind}, ${u}, ${caption}, ${sort++})`;
    }
    if (files.length) {
      // Bucket privado: el envío a WhatsApp usa URLs firmadas temporales
      if (!storageConfigured()) throw new UserError("El almacenamiento de archivos (Vercel Blob) no está configurado. Usa una URL pública mientras tanto.");
      for (const f of files.slice(0, 10)) {
        if (f.size > MEDIA_MAX) throw new UserError(`${f.name} supera 16 MB.`);
        const mime = f.type || "application/octet-stream";
        if (!/^(image\/(jpeg|png|webp)|video\/mp4|application\/pdf)$/.test(mime)) throw new UserError(`${f.name}: formato no admitido por WhatsApp (JPG, PNG, WEBP, MP4, PDF).`);
        const path = `${ctx.orgId}/${productId}/${Date.now()}-${f.name.replace(/[^\w.\-]+/g, "_").slice(-60)}`;
        const stored = await uploadObject("product-media", path, Buffer.from(await f.arrayBuffer()), mime);
        if (!stored) throw new UserError("No se pudo subir el archivo.");
        const kind = mime.startsWith("video/") ? "video" : mime === "application/pdf" ? "document" : "image";
        await sql`insert into product_media(org_id, product_id, kind, storage_path, url, mime_type, caption, sort) values (${ctx.orgId}, ${productId}, ${kind}, ${stored}, null, ${mime}, ${caption}, ${sort++})`;
      }
    }
    revalidatePath(`/products/${productId}`);
    return "Archivos añadidos";
  });
}

export async function mediaOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const [m] = await sql`select * from product_media where id = ${uuid.parse(str(fd, "media_id"))} and org_id = ${ctx.orgId}`;
    if (!m) throw new UserError("Archivo no encontrado.");
    const op = str(fd, "op");
    if (op === "delete") {
      await sql`delete from product_media where id = ${m.id}`;
      if (m.storage_path) await removeObjects("product-media", [m.storage_path]);
    } else if (op === "first") {
      await sql`update product_media set sort = sort + 1 where product_id = ${m.product_id}`;
      await sql`update product_media set sort = 0 where id = ${m.id}`;
    }
    revalidatePath(`/products/${m.product_id}`);
    return "Actualizado";
  });
}

export async function importCatalog(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Selecciona un archivo CSV o Excel.");
    if (file.size > 15 * 1024 * 1024) throw new UserError("El archivo supera 15 MB.");
    if (!/\.(csv|xlsx|txt)$/i.test(file.name)) throw new UserError("Formato no admitido: usa .csv o .xlsx.");
    const rows = await parseFile(Buffer.from(await file.arrayBuffer()), file.name);
    if (!rows.length) throw new UserError("El archivo no contiene filas.");
    if (rows.length > 20000) throw new UserError("Máximo 20.000 filas por importación.");
    const report = await importProducts(ctx.orgId, rows, { source: "import" });
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "catalog.imported", data: { file: file.name, created: report.created, updated: report.updated, errors: report.errors.length } });
    revalidatePath("/products");
    return { message: `Importación completada: ${report.created} nuevos, ${report.updated} actualizados${report.errors.length ? `, ${report.errors.length} filas con errores` : ""}.`, data: report };
  });
}

export async function saveCategory(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const name = z.string().min(2).max(60).parse(str(fd, "name"));
    const synonyms = list(fd, "synonyms").map((s) => s.toLowerCase()).slice(0, 40);
    const id = optStr(fd, "id");
    try {
      if (id) await db()`update categories set name = ${name}, synonyms = ${synonyms} where id = ${uuid.parse(id)} and org_id = ${ctx.orgId}`;
      else await db()`insert into categories(org_id, name, slug, synonyms) values (${ctx.orgId}, ${name}, ${slugify(name)}, ${synonyms})`;
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new UserError("Ya existe una categoría con ese nombre.");
      throw e;
    }
    revalidatePath("/products/categories");
    return "Categoría guardada";
  });
}

export async function deleteCategory(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    await db()`delete from categories where id = ${uuid.parse(str(fd, "id"))} and org_id = ${ctx.orgId}`;
    revalidatePath("/products/categories");
    return "Categoría eliminada (sus productos quedan sin categoría)";
  });
}
