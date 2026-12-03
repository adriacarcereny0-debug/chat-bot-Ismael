import { db, type DbLike } from "@/lib/db";
import { normalize } from "@/lib/text";
import { embed } from "@/ai/media";
import { logger } from "@/lib/logger";
import { bumpDataVersion, cached, dataVersion } from "@/lib/redis";
import { sha256 } from "@/lib/crypto";

/** Trocea texto en fragmentos de ~900 caracteres respetando párrafos. */
export function chunkText(text: string, size = 900, overlap = 120): string[] {
  const clean = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const paras = clean.split(/\n\n/);
  const chunks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if ((cur + "\n\n" + p).length > size && cur) {
      chunks.push(cur);
      cur = cur.slice(-overlap) + "\n\n" + p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
    while (cur.length > size * 1.5) {
      chunks.push(cur.slice(0, size));
      cur = cur.slice(size - overlap);
    }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

export async function indexDocument(orgId: string, documentId: string, sql: DbLike = db()): Promise<number> {
  const [doc] = await sql`select * from kb_documents where id = ${documentId} and org_id = ${orgId}`;
  if (!doc) throw new Error("Documento no encontrado");
  const body = doc.question ? `Pregunta: ${doc.question}\nRespuesta: ${doc.content}` : `${doc.title}\n\n${doc.content}`;
  const chunks = chunkText(body);
  let vectors: number[][] | null = null;
  try {
    vectors = await embed(orgId, chunks);
  } catch (e) {
    logger.warn({ err: e }, "Embeddings no disponibles; se indexa sólo texto completo");
  }
  await sql`delete from kb_chunks where document_id = ${documentId}`;
  for (const [i, c] of chunks.entries()) {
    const v = vectors?.[i];
    await sql`insert into kb_chunks(org_id, document_id, chunk_index, content, embedding)
      values (${orgId}, ${documentId}, ${i}, ${c}, ${v ? `[${v.join(",")}]` : null}::vector)`;
  }
  await sql`update kb_documents set status = 'active' where id = ${documentId}`;
  await bumpDataVersion(orgId, "kb");
  return chunks.length;
}

export interface KbHit {
  documentId: string;
  title: string;
  kind: string;
  content: string;
  score: number;
}

/** Recuperación híbrida: texto completo + similitud vectorial (si hay embeddings), fusión RRF. */
export async function searchKnowledge(orgId: string, query: string, limit = 4, sql: DbLike = db()): Promise<KbHit[]> {
  // Las mismas preguntas se repiten mucho: caché 10 min, invalidada al cambiar la base de conocimiento
  const ver = await dataVersion(orgId, "kb");
  return cached(`kb:${orgId}:${ver}:${limit}:${sha256(normalize(query))}`, 600, () => searchKnowledgeUncached(orgId, query, limit, sql));
}

async function searchKnowledgeUncached(orgId: string, query: string, limit: number, sql: DbLike): Promise<KbHit[]> {
  const q = normalize(query);
  const lexical = await sql`
    select c.id, c.document_id, c.content, d.title, d.kind,
      ts_rank(c.tsv, websearch_to_tsquery('spanish', ${q})) + similarity(public.f_unaccent(lower(c.content)), ${q}) * 0.5 as score
    from kb_chunks c join kb_documents d on d.id = c.document_id
    where c.org_id = ${orgId} and d.status = 'active' and d.authorized
      and (c.tsv @@ websearch_to_tsquery('spanish', ${q}) or similarity(public.f_unaccent(lower(c.content)), ${q}) > 0.12
           or c.tsv @@ to_tsquery('spanish', ${q.split(" ").filter((w) => w.length > 3).map((w) => w.replace(/[^a-z0-9ñ]/g, "")).filter(Boolean).join(" | ") || "zzzz"}))
    order by score desc limit 10`;
  let vector: typeof lexical = [] as unknown as typeof lexical;
  try {
    const v = await embed(orgId, [query]);
    if (v?.[0]) {
      vector = await sql`
        select c.id, c.document_id, c.content, d.title, d.kind, 1 - (c.embedding <=> ${`[${v[0].join(",")}]`}::vector) as score
        from kb_chunks c join kb_documents d on d.id = c.document_id
        where c.org_id = ${orgId} and d.status = 'active' and d.authorized and c.embedding is not null
        order by c.embedding <=> ${`[${v[0].join(",")}]`}::vector limit 10`;
    }
  } catch (e) {
    logger.debug({ err: e }, "búsqueda vectorial omitida");
  }
  const scores = new Map<string, { row: (typeof lexical)[number]; s: number }>();
  const add = (rows: typeof lexical, weight: number) =>
    rows.forEach((r, i) => {
      const prev = scores.get(r.id);
      const s = weight / (60 + i);
      scores.set(r.id, { row: r, s: (prev?.s ?? 0) + s });
    });
  add(lexical, 1);
  add(vector.filter((r) => Number(r.score) > 0.3) as typeof lexical, 1);
  // Respuestas aprobadas por el propietario tienen prioridad
  return [...scores.values()]
    .map(({ row, s }) => ({ documentId: row.document_id, title: row.title, kind: row.kind, content: row.content, score: s * (row.kind === "approved_answer" ? 1.5 : 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
