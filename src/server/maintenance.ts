import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { summarize, type HistoryMessage } from "@/ai/agent";
import type { AiSettingsRow } from "@/ai/prompt";
import { clientFor, type AccountRow } from "./whatsapp-accounts";

/** Sincroniza las plantillas de un número. Las borradas en Meta se eliminan localmente. */
export async function syncAccountTemplates(acc: AccountRow): Promise<number> {
  const sql = db();
  const started = new Date();
  const list = await clientFor(acc).listTemplates();
  for (const t of list) {
    await sql`insert into message_templates(org_id, whatsapp_account_id, name, language, category, status, components, wa_template_id, synced_at)
      values (${acc.org_id}, ${acc.id}, ${t.name}, ${t.language}, ${t.category}, ${t.status}, ${sql.json(t.components as never)}, ${t.id}, now())
      on conflict (org_id, name, language) do update set status = excluded.status, category = excluded.category, components = excluded.components,
        wa_template_id = excluded.wa_template_id, whatsapp_account_id = excluded.whatsapp_account_id, synced_at = now()`;
  }
  await sql`delete from message_templates where whatsapp_account_id = ${acc.id} and synced_at < ${started}`;
  return list.length;
}

/** Sincroniza plantillas aprobadas desde Meta para cada número conectado. */
export async function syncTemplates(): Promise<{ accounts: number; templates: number }> {
  const sql = db();
  const accounts = (await sql`select * from whatsapp_accounts where status = 'connected'`) as unknown as AccountRow[];
  let templates = 0;
  for (const acc of accounts) {
    try {
      templates += await syncAccountTemplates(acc);
    } catch (e) {
      logger.warn({ err: e, account: acc.id }, "No se pudieron sincronizar plantillas");
    }
  }
  return { accounts: accounts.length, templates };
}

/** Resume conversaciones largas para reducir tokens en turnos futuros. */
export async function summarizeLongConversations(limit = 20): Promise<number> {
  const sql = db();
  const convs = await sql`
    select c.id, c.org_id, c.summary, c.summary_upto from conversations c
    where c.last_message_at > now() - interval '7 days' and c.ai_status <> 'thinking'
      and (select count(*) from messages m where m.conversation_id = c.id and m.created_at > coalesce(c.summary_upto, '-infinity')) > 30
    limit ${limit}`;
  let n = 0;
  for (const c of convs) {
    try {
      const [settings] = (await sql`select * from ai_settings where org_id = ${c.org_id}`) as unknown as AiSettingsRow[];
      // Se resume todo salvo los últimos 20 mensajes (que el agente ve literalmente)
      const msgs = (await sql`select direction, sender, type, body, transcript, created_at from messages
        where conversation_id = ${c.id} and created_at > coalesce(${c.summary_upto}, '-infinity'::timestamptz)
        order by created_at`) as unknown as HistoryMessage[];
      const toSummarize = msgs.slice(0, Math.max(0, msgs.length - 20));
      if (!toSummarize.length) continue;
      const summary = await summarize(c.org_id, settings, c.summary, toSummarize, c.id);
      await sql`update conversations set summary = ${summary}, summary_upto = ${toSummarize[toSummarize.length - 1].created_at} where id = ${c.id}`;
      n++;
    } catch (e) {
      logger.warn({ err: e, conversation: c.id }, "No se pudo resumir la conversación");
    }
  }
  return n;
}
