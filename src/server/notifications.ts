import { db, type DbLike } from "@/lib/db";

export async function notify(
  n: {
    orgId: string;
    kind: string;
    title: string;
    body?: string;
    priority?: "low" | "normal" | "high" | "urgent";
    link?: string;
    conversationId?: string | null;
    userId?: string | null;
  },
  sql: DbLike = db(),
): Promise<void> {
  // El simulador del panel no genera avisos al equipo
  if (n.conversationId) {
    const [c] = await sql`select is_sandbox from conversations where id = ${n.conversationId}`;
    if (c?.is_sandbox) return;
  }
  // Evita duplicados: misma conversación + tipo sin leer en los últimos 30 min
  if (n.conversationId) {
    const dup = await sql`select 1 from notifications where org_id = ${n.orgId} and conversation_id = ${n.conversationId}
      and kind = ${n.kind} and read_at is null and created_at > now() - interval '30 minutes' limit 1`;
    if (dup.length) return;
  }
  await sql`insert into notifications(org_id, user_id, kind, priority, title, body, link, conversation_id)
    values (${n.orgId}, ${n.userId ?? null}, ${n.kind}, ${n.priority ?? "normal"}, ${n.title}, ${n.body ?? null},
            ${n.link ?? null}, ${n.conversationId ?? null})`;
}
