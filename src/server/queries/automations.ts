import { db } from "@/lib/db";
import type { TemplateOpt } from "@/components/automations/editor";

export async function editorOptions(orgId: string): Promise<{ templates: TemplateOpt[]; members: { id: string; name: string }[] }> {
  const sql = db();
  const tpls = await sql`select name, language, status, category, components from message_templates where org_id = ${orgId} order by name, language`;
  const members = await sql`select m.user_id as id, coalesce(p.full_name, p.email) as name from memberships m left join profiles p on p.user_id = m.user_id where m.org_id = ${orgId} and m.active order by 2`;
  return {
    templates: tpls.map((t) => {
      const body = (t.components as { type: string; text?: string }[]).find((c) => c.type === "BODY")?.text ?? "";
      const params = new Set(body.match(/\{\{\d+\}\}/g) ?? []).size;
      return { name: t.name, language: t.language, status: t.status, category: t.category, params };
    }),
    members: members.map((m) => ({ id: m.id, name: m.name ?? "Usuario" })),
  };
}
