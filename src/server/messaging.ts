import { db, type DbLike } from "@/lib/db";
import { truncate } from "@/lib/text";
import { enqueueOutbound } from "@/queue/queues";

export interface QueueMessageInput {
  orgId: string;
  conversationId: string;
  sender: "ai" | "agent" | "system" | "automation";
  authorId?: string | null;
  type?: "text" | "image" | "video" | "document" | "template";
  body?: string | null;
  media?: Record<string, unknown> | null; // {product_media_id} | {storage_path, bucket, mime_type, filename} | {link}
  template?: { name: string; language: string; components?: unknown[] } | null;
  idempotencyKey?: string | null;
  aiMeta?: unknown;
}

/** Inserta un mensaje saliente en cola (idempotente por idempotencyKey). Devuelve el id o null si ya existía. */
export async function queueMessage(m: QueueMessageInput, sql: DbLike = db()): Promise<string | null> {
  const type = m.type ?? "text";
  const media = m.template ? { template: m.template } : (m.media ?? null);
  const rows = await sql`
    insert into messages(org_id, conversation_id, direction, sender, author_id, type, body, media, status, idempotency_key, ai_meta)
    values (${m.orgId}, ${m.conversationId}, 'out', ${m.sender}, ${m.authorId ?? null}, ${type}, ${m.body ?? null},
            ${media ? sql.json(media as never) : null}, 'queued', ${m.idempotencyKey ?? null}, ${m.aiMeta === undefined ? null : sql.json(m.aiMeta as never)})
    on conflict (org_id, idempotency_key) where idempotency_key is not null do nothing
    returning id`;
  if (!rows.length) return null;
  const preview = m.body ?? (m.template ? `[Plantilla ${m.template.name}]` : `[${type}]`);
  await sql`update conversations set last_message_at = now(), last_message_preview = ${truncate(preview, 140)} where id = ${m.conversationId}`;
  return rows[0].id as string;
}

export async function queueAndSend(messages: QueueMessageInput[]): Promise<string[]> {
  const ids: string[] = [];
  for (const m of messages) {
    const id = await queueMessage(m);
    if (id) ids.push(id);
  }
  if (messages[0]) await enqueueOutbound(messages[0].conversationId);
  return ids;
}
