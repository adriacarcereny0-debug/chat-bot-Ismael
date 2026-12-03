import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Page, Section, buttonClass } from "@/components/ui";
import { SettingsHeader } from "@/components/settings/header";

export const metadata = { title: "Datos y RGPD" };

export default async function DataPage() {
  const ctx = await requirePage("admin");
  const [o] = await db()`select retention_days from organizations where id = ${ctx.orgId}`;
  const [c] = await db()`select (select count(*)::int from customers where org_id = ${ctx.orgId} and erased_at is not null) as erased,
    (select count(*)::int from customers where org_id = ${ctx.orgId} and opted_out_at is not null) as opted_out`;
  return (
    <>
      <SettingsHeader active="/settings/data" />
      <Page className="max-w-5xl">
        <Section title="Exportar" description="Archivos CSV (separador «;», compatibles con Excel). Cada exportación queda registrada en auditoría.">
          <div className="flex flex-wrap gap-2">
            <a className={buttonClass("secondary")} href="/api/export/customers" download>Clientes</a>
            <a className={buttonClass("secondary")} href="/api/export/orders">Pedidos</a>
            <a className={buttonClass("secondary")} href="/api/products/export">Catálogo</a>
          </div>
        </Section>
        <Section title="Derechos de los clientes" description="Acceso, portabilidad y supresión (RGPD arts. 15, 17 y 20).">
          <ul className="grid list-disc gap-1 pl-4 text-[13px] text-ink-2">
            <li>Desde la ficha de cada cliente puedes descargar todos sus datos (JSON) o eliminarlos. La eliminación borra mensajes, archivos, notas, direcciones guardadas y datos de contacto. Los pedidos y facturas emitidas se conservan por obligación fiscal.</li>
            <li>Si un cliente escribe «baja», «stop» o similar, se registra la baja y ya no recibe mensajes automáticos ni comerciales.</li>
            <li>Clientes eliminados: {c.erased} · dados de baja: {c.opted_out}.</li>
          </ul>
        </Section>
        <Section title="Conservación" description="Se aplica cada noche.">
          <p className="text-[13px] text-ink-2">El contenido de los mensajes y sus archivos con más de <strong className="text-ink">{o.retention_days} días</strong> se elimina automáticamente. Cámbialo en Empresa.</p>
        </Section>
        <Section title="Copias de seguridad" description="Responsabilidad de la plataforma.">
          <ul className="grid list-disc gap-1 pl-4 text-[13px] text-ink-2">
            <li>Base de datos: copias diarias gestionadas por Supabase y, en planes con PITR, recuperación a un instante concreto.</li>
            <li>Archivos (fotos, audios, PDF): almacenamiento privado de Supabase con URLs firmadas de corta duración.</li>
            <li>Procedimiento de restauración documentado en docs/OPERATIONS.md.</li>
          </ul>
        </Section>
      </Page>
    </>
  );
}
