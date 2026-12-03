import { db } from "@/lib/db";
import { requireAction } from "@/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Avisos prioritarios recientes para alertas de escritorio (consulta ligera). */
export async function GET(req: Request) {
  let ctx;
  try {
    ctx = await requireAction("viewer");
  } catch {
    return Response.json({ items: [] }, { status: 401 });
  }
  const since = new URL(req.url).searchParams.get("since");
  const sinceDate = since && !Number.isNaN(Date.parse(since)) ? new Date(since) : new Date(Date.now() - 60_000);
  const [m] = await db()`select notify_handoffs from memberships where org_id = ${ctx.orgId} and user_id = ${ctx.user.id}`;
  if (m && !m.notify_handoffs) return Response.json({ items: [], now: new Date().toISOString() });
  const items = await db()`select id, title, body, link, priority from notifications
    where org_id = ${ctx.orgId} and (user_id is null or user_id = ${ctx.user.id}) and read_at is null
      and priority in ('high','urgent') and created_at > ${sinceDate} order by created_at limit 5`;
  return Response.json({ items, now: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
}
