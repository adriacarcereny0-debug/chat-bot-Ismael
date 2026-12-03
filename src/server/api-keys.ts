import { db } from "@/lib/db";
import { randomToken, sha256 } from "@/lib/crypto";

export async function createApiKey(orgId: string, name: string, createdBy: string | null): Promise<string> {
  const key = `mb_${randomToken(24)}`;
  await db()`insert into api_keys(org_id, name, prefix, key_hash, created_by) values (${orgId}, ${name}, ${key.slice(0, 10)}, ${sha256(key)}, ${createdBy})`;
  return key; // sólo se muestra una vez
}

export async function authenticateApiKey(req: Request, scope: string): Promise<{ orgId: string; keyId: string } | null> {
  const h = req.headers.get("authorization") ?? "";
  const key = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  if (!key.startsWith("mb_")) return null;
  const [row] = await db()`select id, org_id, scopes from api_keys where key_hash = ${sha256(key)} and revoked_at is null`;
  if (!row || !(row.scopes as string[]).includes(scope)) return null;
  await db()`update api_keys set last_used_at = now() where id = ${row.id}`;
  return { orgId: row.org_id, keyId: row.id };
}
