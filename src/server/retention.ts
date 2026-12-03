import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { removeObjects, type Bucket } from "@/lib/storage";

/**
 * Política de conservación: primero borra del almacenamiento los archivos de los
 * mensajes que van a caducar (si no, quedarían huérfanos) y después vacía su contenido.
 */
export async function runRetention(): Promise<{ expired: number; files: number }> {
  const sql = db();
  let files = 0;
  for (;;) {
    const rows = await sql`select m.id, m.media->>'storage_path' as path, coalesce(m.media->>'bucket', 'chat-media') as bucket
      from messages m join organizations o on o.id = m.org_id
      where m.created_at < now() - make_interval(days => o.retention_days) and m.media ? 'storage_path' limit 500`;
    if (!rows.length) break;
    const byBucket = new Map<string, string[]>();
    for (const r of rows) byBucket.set(r.bucket, [...(byBucket.get(r.bucket) ?? []), r.path]);
    try {
      for (const [bucket, paths] of byBucket) await removeObjects(bucket as Bucket, paths);
    } catch (e) {
      logger.error({ err: e }, "Retención: no se pudieron borrar archivos; se reintentará");
      break;
    }
    await sql`update messages set media = media - 'storage_path' where id = any(${rows.map((r) => r.id)}::uuid[])`;
    files += rows.length;
  }
  const [r] = await sql`select public.apply_retention() as n`;
  return { expired: r.n, files };
}
