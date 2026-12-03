import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { signedUrl } from "@/lib/storage";
import { requirePage, can } from "@/server/auth";
import { Badge, Field, Input, Notice, Page, PageHeader, Section, Table, Td, Th } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { ProductForm } from "@/components/catalog/product-form";
import { addProductMedia, deleteVariant, mediaOp, productOp, saveVariant } from "@/server/actions/catalog";
import { formatMoney, dateTime } from "@/lib/format";

export const metadata = { title: "Producto" };

export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; duplicated?: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sql = db();
  const canEdit = can(ctx, "manager");
  const [p] = canEdit
    ? await sql`select p.*, pp.cost_cents, pp.min_price_cents, pp.max_discount_pct from products p left join product_private pp on pp.product_id = p.id where p.id = ${id} and p.org_id = ${ctx.orgId} and p.deleted_at is null`
    : await sql`select p.* from products p where p.id = ${id} and p.org_id = ${ctx.orgId} and p.deleted_at is null`;
  if (!p) notFound();
  const [categories, variants, media, rel, stats] = await Promise.all([
    sql`select id, name from categories where org_id = ${ctx.orgId} order by sort, name`,
    sql`select * from product_variants where product_id = ${id} order by created_at`,
    sql`select * from product_media where product_id = ${id} order by sort, created_at`,
    sql`select string_agg(r.reference, ', ') as refs from product_relations pr join products r on r.id = pr.related_id where pr.product_id = ${id}`,
    sql`select (select coalesce(sum(oi.quantity),0)::int from order_items oi join orders o on o.id = oi.order_id where oi.product_id = ${id} and o.status not in ('cancelled','returned')) as sold,
               (select count(*)::int from stock_alerts where product_id = ${id} and notified_at is null) as waiting`,
  ]);
  type MediaRow = { id: string; kind: string; caption: string | null; storage_path: string | null; url: string | null };
  const thumbs = await Promise.all((media as unknown as MediaRow[]).map(async (m) => ({ ...m, src: m.storage_path ? await signedUrl("product-media", m.storage_path, 900) : m.url })));
  const cur = ctx.org.currency;

  if (!canEdit) {
    return (
      <>
        <PageHeader title={p.name} description={`${p.reference} · ${formatMoney(p.sale_price_cents ?? p.price_cents, cur)} · stock ${p.stock}`} />
        <Page><p className="max-w-2xl whitespace-pre-wrap">{p.description}</p></Page>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title={p.name}
        description={<span className="flex flex-wrap items-center gap-2">{p.reference} {p.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>} · {stats[0].sold} vendidos · actualizado {dateTime(p.updated_at, ctx.org.timezone)}</span>}
        actions={
          <>
            <ActionForm action={productOp}><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="toggle" /><SubmitButton variant="secondary">{p.active ? "Desactivar" : "Activar"}</SubmitButton></ActionForm>
            <ActionForm action={productOp}><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="duplicate" /><SubmitButton variant="secondary" pendingText="Duplicando…">Duplicar</SubmitButton></ActionForm>
          </>
        }
      />
      <Page className="max-w-5xl">
        {sp.created && <div className="mb-4"><Notice tone="accent">Producto creado. Añade fotos para que la IA pueda enviarlas.</Notice></div>}
        {sp.duplicated && <div className="mb-4"><Notice tone="info">Copia creada inactiva y sin stock. Revísala y actívala.</Notice></div>}
        {stats[0].waiting > 0 && <div className="mb-4"><Notice tone="warn">{stats[0].waiting} cliente(s) esperan aviso de reposición. Al subir el stock, la automatización «Vuelve a haber stock» les avisará si está activa.</Notice></div>}

        <Section title="Fotos y vídeos" description="La IA puede enviarlas por WhatsApp. Formatos: JPG, PNG, WEBP, MP4 (máx. 16 MB) y PDF.">
          {thumbs.length > 0 && (
            <ul className="mb-4 grid grid-cols-3 gap-2 sm:grid-cols-5">
              {thumbs.map((m, i) => (
                <li key={m.id} className="group relative overflow-hidden rounded-md border border-line bg-subtle">
                  {m.kind === "image" && m.src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={m.src} alt={m.caption ?? p.name} className="aspect-square w-full object-cover" />
                  ) : (
                    <div className="grid aspect-square place-items-center text-[12px] text-ink-3">{m.kind === "video" ? "Vídeo" : "PDF"}</div>
                  )}
                  <div className="flex items-center justify-between gap-1 border-t border-line bg-surface px-1.5 py-1">
                    <span className="text-[11px] text-ink-3">{i === 0 ? "Principal" : `#${i + 1}`}</span>
                    <span className="flex gap-1">
                      {i > 0 && <ActionForm action={mediaOp}><input type="hidden" name="media_id" value={m.id} /><input type="hidden" name="op" value="first" /><SubmitButton variant="ghost" size="sm" pendingText="…">Principal</SubmitButton></ActionForm>}
                      <ActionForm action={mediaOp}><input type="hidden" name="media_id" value={m.id} /><input type="hidden" name="op" value="delete" /><ConfirmSubmit message="¿Eliminar este archivo?" variant="ghost">Quitar</ConfirmSubmit></ActionForm>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={addProductMedia} resetOnSuccess className="grid max-w-xl gap-2">
            <input type="hidden" name="product_id" value={id} />
            <Field label="Subir archivos"><input type="file" name="files" multiple accept="image/jpeg,image/png,image/webp,video/mp4,application/pdf" className="text-[13px]" /></Field>
            <Field label="o URL pública (https)"><Input name="url" placeholder="https://…" /></Field>
            <Field label="Pie de foto (opcional)"><Input name="caption" /></Field>
            <div><SubmitButton variant="secondary" pendingText="Subiendo…">Añadir</SubmitButton></div>
          </ActionForm>
        </Section>

        <Section title="Variantes" description="Colores o medidas con precio y stock propios. Si el precio queda vacío se usa el del producto.">
          {variants.length > 0 && (
            <Table className="mb-4">
              <thead><tr><Th>Variante</Th><Th>Color</Th><Th>Medidas</Th><Th className="text-right">Precio</Th><Th className="text-right">Stock</Th><Th /></tr></thead>
              <tbody>
                {variants.map((v) => (
                  <tr key={v.id}>
                    <Td><span className="font-medium">{v.name}</span>{v.sku && <span className="ml-1 text-[12px] text-ink-3">{v.sku}</span>}{!v.active && <Badge className="ml-1">Inactiva</Badge>}</Td>
                    <Td>{v.color ?? "—"}</Td>
                    <Td className="tabular">{v.width_cm ? `${Number(v.width_cm)}×${v.length_cm ? Number(v.length_cm) : "?"}` : "—"}</Td>
                    <Td className="text-right tabular">{v.price_cents != null ? formatMoney(v.price_cents, cur) : "—"}</Td>
                    <Td className="text-right tabular">{v.stock}</Td>
                    <Td className="text-right"><ActionForm action={deleteVariant}><input type="hidden" name="variant_id" value={v.id} /><ConfirmSubmit message="¿Eliminar variante?" variant="ghost">Eliminar</ConfirmSubmit></ActionForm></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <ActionForm action={saveVariant} resetOnSuccess className="grid max-w-2xl gap-2 sm:grid-cols-6">
            <input type="hidden" name="product_id" value={id} />
            <Field label="Nombre" className="sm:col-span-2"><Input name="name" required placeholder="Gris 160x200" /></Field>
            <Field label="Color"><Input name="color" /></Field>
            <Field label="Ancho"><Input name="width_cm" inputMode="decimal" /></Field>
            <Field label="Largo"><Input name="length_cm" inputMode="decimal" /></Field>
            <Field label="SKU"><Input name="sku" /></Field>
            <Field label="Precio" className="sm:col-span-2"><Input name="price" inputMode="decimal" /></Field>
            <Field label="Stock"><Input name="stock" type="number" defaultValue={0} /></Field>
            <div className="grid content-end sm:col-span-3"><div><SubmitButton variant="secondary">Añadir variante</SubmitButton></div></div>
          </ActionForm>
        </Section>

        <ProductForm p={p} categories={categories as never} related={rel[0]?.refs ?? ""} currency={cur} />

        <Section title="Eliminar" description="Se conserva en pedidos y presupuestos anteriores.">
          <ActionForm action={productOp}><input type="hidden" name="id" value={id} /><input type="hidden" name="op" value="delete" /><ConfirmSubmit message="¿Eliminar este producto del catálogo?" size="md">Eliminar producto</ConfirmSubmit></ActionForm>
        </Section>
      </Page>
    </>
  );
}
