import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Field, Input, Page, PageHeader, Section } from "@/components/ui";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/ui/client";
import { deleteCategory, saveCategory } from "@/server/actions/catalog";

export const metadata = { title: "Categorías" };

export default async function CategoriesPage() {
  const ctx = await requirePage("manager");
  const cats = await db()`select c.*, (select count(*)::int from products p where p.category_id = c.id and p.deleted_at is null) as n from categories c where org_id = ${ctx.orgId} order by sort, name`;
  return (
    <>
      <PageHeader title="Categorías" description="Los sinónimos ayudan a la IA a entender cómo llaman tus clientes a cada tipo de mueble (p. ej. «sillón», «chaise longue»)." />
      <Page className="max-w-4xl">
        <Section title="Nueva categoría">
          <ActionForm action={saveCategory} resetOnSuccess className="grid max-w-lg gap-2">
            <Field label="Nombre"><Input name="name" required /></Field>
            <Field label="Sinónimos" hint="Separados por comas"><Input name="synonyms" /></Field>
            <div><SubmitButton variant="secondary">Crear</SubmitButton></div>
          </ActionForm>
        </Section>
        <Section title="Categorías existentes">
          <ul className="grid gap-3">
            {cats.map((c) => (
              <li key={c.id} className="rounded-md border border-line bg-surface p-3">
                <ActionForm action={saveCategory} className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
                  <input type="hidden" name="id" value={c.id} />
                  <Field label={`Nombre · ${c.n} productos`}><Input name="name" defaultValue={c.name} required /></Field>
                  <Field label="Sinónimos"><Input name="synonyms" defaultValue={(c.synonyms as string[]).join(", ")} /></Field>
                  <SubmitButton variant="secondary" size="sm">Guardar</SubmitButton>
                </ActionForm>
                <ActionForm action={deleteCategory} className="mt-2">
                  <input type="hidden" name="id" value={c.id} />
                  <ConfirmSubmit variant="ghost" message={`¿Eliminar «${c.name}»? Sus productos quedarán sin categoría.`}>Eliminar</ConfirmSubmit>
                </ActionForm>
              </li>
            ))}
          </ul>
        </Section>
      </Page>
    </>
  );
}
