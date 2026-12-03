import { db, type DbLike } from "@/lib/db";
import { logger } from "@/lib/logger";

export type ActorType = "user" | "system" | "ai" | "api" | "webhook";

export async function audit(
  entry: { orgId: string | null; actorType: ActorType; actorId?: string | null; action: string; entity?: string; entityId?: string; data?: unknown; ip?: string | null },
  sql: DbLike = db(),
): Promise<void> {
  try {
    await sql`insert into audit_logs(org_id, actor_type, actor_id, action, entity, entity_id, data, ip)
      values (${entry.orgId}, ${entry.actorType}, ${entry.actorId ?? null}, ${entry.action}, ${entry.entity ?? null},
              ${entry.entityId ?? null}, ${entry.data === undefined ? null : sql.json(entry.data as never)}, ${entry.ip ?? null})`;
  } catch (e) {
    logger.error({ err: e, action: entry.action }, "No se pudo registrar la auditoría");
  }
}
