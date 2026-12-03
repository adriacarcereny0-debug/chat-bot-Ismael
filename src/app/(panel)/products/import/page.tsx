import { requirePage } from "@/server/auth";
import { Kbd, Page, PageHeader, Section } from "@/components/ui";
import { ImportForm } from "@/components/catalog/import-form";

export const metadata = { title: "Importar catálogo" };

const COLS: [string, string][] = [
  ["referencia", "Obligatoria. Identifica el producto: si ya existe se actualiza."],
  ["nombre", "Obligatorio."],
  ["precio", "Obligatorio. Admite 1.299,90 o 1299.90."],
  ["categoria", "Nombre de la categoría (se crea si no existe)."],
  ["precio_oferta, descripcion, stock", ""],
  ["ancho, largo, alto, medidas", "Medidas en cm."],
  ["colores, materiales", "Separados por | o comas."],
  ["plazo_min, plazo_max, garantia_meses", "Días y meses."],
  ["transporte, montaje, coste_montaje", "montaje: sí/no."],
  ["imagenes, videos", "URLs https separadas por |."],
  ["relacionados", "Referencias de complementos separadas por |."],
  ["precio_minimo, descuento_max, coste", "Privados: nunca se muestran al cliente ni a la IA."],
  ["referencia_padre, variante", "Para variantes: la fila se añade como variante del producto padre."],
  ["activo", "sí/no."],
];

export default async function ImportPage() {
  await requirePage("manager");
  return (
    <>
      <PageHeader title="Importar catálogo" description="CSV (separado por ; o ,) o Excel .xlsx con cabecera en la primera fila. También se aceptan cabeceras en inglés." />
      <Page className="max-w-5xl">
        <Section title="Archivo" description="Se puede repetir sin duplicar: los productos se identifican por referencia.">
          <ImportForm />
        </Section>
        <Section title="Columnas reconocidas" description={<>Para sincronizar automáticamente desde tu tienda online o ERP usa la API (<Kbd>POST /api/v1/products</Kbd>) con una clave de Ajustes → API.</>}>
          <dl className="grid max-w-2xl gap-y-2 text-[13px] sm:grid-cols-[minmax(0,14rem)_1fr]">
            {COLS.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-mono text-[12.5px]">{k}</dt>
                <dd className="text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </Page>
    </>
  );
}
