import Link from "next/link";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { Badge, Empty, Input, LinkButton, Notice, Page, PageHeader, Select, Table, Tabs, Td, Th, buttonClass } from "@/components/ui";
import { formatMoney } from "@/lib/format";

export const metadata = { title: "Catálogo" };
const PAGE = 50;

export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string; cat?: string; stock?: string; p?: string; deleted?: string; status?: string }> }) {
  const ctx = await requirePage("viewer");
  const sp = await searchParams;
  const sql = db();
  const q = (sp.q ?? "").trim();
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const page = Math.max(1, Number(sp.p) || 1);
  const status = sp.status === "inactive" ? "inactive" : sp.status === "all" ? "all" : "active";
  const categories = await sql`select id, name from categories where org_id = ${ctx.orgId} order by sort, name`;
  const where = sql`p.org_id = ${ctx.orgId} and p.deleted_at is null
    ${status === "active" ? sql`and p.active` : status === "inactive" ? sql`and not p.active` : sql``}
    ${q ? sql`and (p.name ilike ${like} or p.reference ilike ${like} or p.search_tsv @@ websearch_to_tsquery('spanish', public.f_unaccent(${q})))` : sql``}
    ${sp.cat ? sql`and p.category_id = ${sp.cat}` : sql``}
    ${sp.stock === "out" ? sql`and p.stock <= 0` : sp.stock === "low" ? sql`and p.stock between 1 and 3` : sql``}`;
  const [{ total }] = await sql`select count(*)::int total from products p where ${where}`;
  const rows = await sql`
    select p.id, p.name, p.reference, p.price_cents, p.sale_price_cents, p.stock, p.active, p.allow_backorder, c.name as category,
      (select count(*)::int from product_variants v where v.product_id = p.id) as variants,
      (select count(*)::int from product_media m where m.product_id = p.id) as media,
      pp.min_price_cents
    from products p left join categories c on c.id = p.category_id left join product_private pp on pp.product_id = p.id
    where ${where} order by p.updated_at desc limit ${PAGE} offset ${(page - 1) * PAGE}`;
  const canEdit = can(ctx, "manager");
  const qs = (o: Record<string, string | undefined>) => {
    const u = new URLSearchParams(Object.entries({ q, cat: sp.cat, stock: sp.stock, status, ...o }).filter(([, v]) => v) as [string, string][]);
    return `/products?${u}`;
  };
  return (
    <>
      <PageHeader
        title="Catálogo"
        description="Única fuente de verdad para la IA: precios, stock y plazos se leen de aquí en cada respuesta."
        actions={
          canEdit && (
            <>
              <LinkButton href="/products/categories" variant="ghost">Categorías</LinkButton>
              <a href="/api/products/export" className={buttonClass("ghost")}>Exportar CSV</a>
              <LinkButton href="/products/import">Importar</LinkButton>
              <LinkButton href="/products/new" variant="primary">Nuevo producto</LinkButton>
            </>
          )
        }
      >
        <Tabs active={qs({ p: undefined })} items={[
          { href: qs({ status: "active", p: undefined }), label: "Activos" },
          { href: qs({ status: "inactive", p: undefined }), label: "Inactivos" },
          { href: qs({ status: "all", p: undefined }), label: "Todos" },
        ]} />
      </PageHeader>
      <Page className="grid gap-4">
        {sp.deleted && <Notice tone="accent">Producto eliminado. Los pedidos históricos lo conservan.</Notice>}
        <form className="flex flex-wrap gap-2">
          <input type="hidden" name="status" value={status} />
          <Input name="q" defaultValue={q} placeholder="Buscar por nombre, referencia, color…" className="w-72" />
          <Select name="cat" defaultValue={sp.cat ?? ""} className="w-48">
            <option value="">Todas las categorías</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select name="stock" defaultValue={sp.stock ?? ""} className="w-40">
            <option value="">Cualquier stock</option>
            <option value="low">Pocas unidades</option>
            <option value="out">Agotados</option>
          </Select>
          <button className={buttonClass("secondary")}>Filtrar</button>
        </form>
        {rows.length === 0 ? (
          <Empty title={q || sp.cat || sp.stock ? "Ningún producto coincide" : "Aún no hay productos"} action={canEdit && <LinkButton href="/products/import" variant="primary">Importar catálogo</LinkButton>}>
            Importa tu catálogo desde CSV/Excel, sincronízalo por API o crea los productos uno a uno.
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr><Th>Producto</Th><Th>Categoría</Th><Th className="text-right">Precio</Th>{canEdit && <Th className="text-right">Mínimo</Th>}<Th className="text-right">Stock</Th><Th>Estado</Th></tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-subtle/50">
                  <Td>
                    <Link href={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                    <p className="text-[12px] text-ink-3">{p.reference}{p.variants ? ` · ${p.variants} variantes` : ""}{p.media ? "" : " · sin fotos"}</p>
                  </Td>
                  <Td className="text-ink-2">{p.category ?? "—"}</Td>
                  <Td className="text-right tabular">
                    {p.sale_price_cents ? (<><span className="font-medium">{formatMoney(p.sale_price_cents, ctx.org.currency)}</span> <s className="text-ink-3">{formatMoney(p.price_cents, ctx.org.currency)}</s></>) : formatMoney(p.price_cents, ctx.org.currency)}
                  </Td>
                  {canEdit && <Td className="text-right text-ink-2 tabular">{p.min_price_cents ? formatMoney(p.min_price_cents, ctx.org.currency) : "—"}</Td>}
                  <Td className="text-right tabular">{p.stock <= 0 ? <span className="text-danger">{p.allow_backorder ? "Bajo pedido" : "0"}</span> : p.stock}</Td>
                  <Td>{p.active ? <Badge tone="accent">Activo</Badge> : <Badge>Inactivo</Badge>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {total > PAGE && (
          <div className="flex items-center justify-between text-[12.5px] text-ink-2">
            <span>{(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} de {total}</span>
            <div className="flex gap-2">
              {page > 1 && <LinkButton size="sm" href={qs({ p: String(page - 1) })}>Anterior</LinkButton>}
              {page * PAGE < total && <LinkButton size="sm" href={qs({ p: String(page + 1) })}>Siguiente</LinkButton>}
            </div>
          </div>
        )}
      </Page>
    </>
  );
}
