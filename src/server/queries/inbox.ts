import "server-only";
import { db } from "@/lib/db";

export type InboxFilter = "all" | "human" | "ai" | "mine" | "unassigned" | "closed" | "failed";

export async function listConversations(orgId: string, userId: string, f: InboxFilter, q: string, limit = 60) {
  const sql = db();
  const term = q.trim();
  const like = `%${term.replace(/[%_]/g, "")}%`;
  return sql`
    select c.id, c.mode, c.status, c.priority, c.handoff_reason, c.last_message_at, c.last_message_preview, c.unread_count, c.assigned_to, c.ai_status,
           coalesce(cu.name, cu.profile_name, '+' || cu.wa_id) as customer, cu.stage, cu.wa_id
    from conversations c join customers cu on cu.id = c.customer_id
    where c.org_id = ${orgId} and cu.erased_at is null and not c.is_sandbox
      ${f === "closed" ? sql`and c.status = 'closed'` : sql`and c.status <> 'closed'`}
      ${f === "human" ? sql`and c.mode = 'manual' and c.handoff_reason is not null` : sql``}
      ${f === "ai" ? sql`and c.mode in ('auto','copilot')` : sql``}
      ${f === "mine" ? sql`and c.assigned_to = ${userId}` : sql``}
      ${f === "unassigned" ? sql`and c.assigned_to is null and c.mode = 'manual'` : sql``}
      ${f === "failed" ? sql`and exists (select 1 from messages m where m.conversation_id = c.id and m.direction = 'out' and m.status = 'failed' and m.created_at > now() - interval '7 days')` : sql``}
      ${term ? sql`and (cu.name ilike ${like} or cu.profile_name ilike ${like} or cu.wa_id like ${like} or c.last_message_preview ilike ${like}
                 or exists (select 1 from messages m where m.conversation_id = c.id and m.body ilike ${like}))` : sql``}
    order by case c.priority when 'urgent' then 0 when 'high' then 1 else 2 end, c.last_message_at desc nulls last
    limit ${limit}`;
}

export async function inboxCounts(orgId: string, userId: string) {
  const [r] = await db()`select
      count(*) filter (where status <> 'closed')::int as all,
      count(*) filter (where status <> 'closed' and mode = 'manual' and handoff_reason is not null)::int as human,
      count(*) filter (where status <> 'closed' and assigned_to = ${userId})::int as mine
    from conversations where org_id = ${orgId} and not is_sandbox`;
  return r;
}

export async function conversationDetail(orgId: string, id: string) {
  const sql = db();
  const [conv] = await sql`
    select c.*, cu.id as customer_id, cu.name, cu.profile_name, cu.wa_id, cu.email, cu.stage, cu.stage_locked, cu.intent_score, cu.tags,
           cu.budget_min_cents, cu.budget_max_cents, cu.interests, cu.language as customer_language, cu.opted_out_at, cu.marketing_opt_in, cu.created_at as customer_since,
           wa.display_phone, wa.status as wa_status
    from conversations c join customers cu on cu.id = c.customer_id join whatsapp_accounts wa on wa.id = c.whatsapp_account_id
    where c.id = ${id} and c.org_id = ${orgId}`;
  if (!conv) return null;
  const messages = await sql`
    select * from (select m.id, m.direction, m.sender, m.author_id, m.type, m.body, m.media, m.transcript, m.status, m.error, m.ai_meta, m.created_at,
             p.full_name as author_name
           from messages m left join profiles p on p.user_id = m.author_id
           where m.conversation_id = ${id} order by m.created_at desc limit 200) x order by created_at`;
  const [draft] = await sql`select * from ai_drafts where conversation_id = ${id} and status = 'pending' order by created_at desc limit 1`;
  const notes = await sql`select n.*, p.full_name, p.email from customer_notes n left join profiles p on p.user_id = n.author_id where n.customer_id = ${conv.customer_id} order by n.created_at desc limit 20`;
  const quotes = await sql`select id, number, status, total_cents, created_at from quotes where customer_id = ${conv.customer_id} order by created_at desc limit 5`;
  const orders = await sql`select id, number, status, payment_status, total_cents, created_at from orders where customer_id = ${conv.customer_id} order by created_at desc limit 5`;
  const members = await sql`select m.user_id, coalesce(p.full_name, p.email) as name from memberships m left join profiles p on p.user_id = m.user_id where m.org_id = ${orgId} and m.active and m.role <> 'viewer' order by 2`;
  const quickReplies = await sql`select shortcut, body from quick_replies where org_id = ${orgId} order by shortcut`;
  const templates = await sql`select id, name, language, category, components from message_templates where org_id = ${orgId} and status = 'APPROVED' order by name`;
  return { conv, messages, draft, notes, quotes, orders, members, quickReplies, templates };
}
