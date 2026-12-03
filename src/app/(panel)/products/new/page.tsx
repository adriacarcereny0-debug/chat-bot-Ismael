import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Page, PageHeader } from "@/components/ui";
import { ProductForm } from "@/components/catalog/product-form";

export const metadata = { title: "Nuevo producto" };

export default async function NewProduct() {
  const ctx = await requirePage("manager");
  const categories = await db()`select id, name from categories where org_id = ${ctx.orgId} order by sort, name`;
  return (
    <>
      <PageHeader title="Nuevo producto" />
      <Page className="max-w-5xl"><ProductForm categories={categories as never} currency={ctx.org.currency} /></Page>
    </>
  );
}
