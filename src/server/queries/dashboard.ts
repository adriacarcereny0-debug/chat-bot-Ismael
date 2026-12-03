import "server-only";
import { db } from "@/lib/db";

export async function dashboardData(orgId: string, days: number, tz: string) {
  const sql = db();
  const since = sql`now() - make_interval(days => ${days})`;
  const [k] = await sql`
    select
      (select count(*)::int from conversations where org_id = ${orgId} and not is_sandbox and created_at >= ${since}) as conversations,
      (select count(distinct customer_id)::int from conversations where org_id = ${orgId} and not is_sandbox and last_message_at >= ${since}) as active_customers,
      (select count(*)::int from customers where org_id = ${orgId} and not is_sandbox and created_at >= ${since}) as new_customers,
      (select count(*)::int from messages where org_id = ${orgId} and conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox) and direction = 'in' and created_at >= ${since}) as msgs_in,
      (select count(*)::int from messages where org_id = ${orgId} and conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox) and direction = 'out' and sender = 'ai' and created_at >= ${since}) as msgs_ai,
      (select count(*)::int from messages where org_id = ${orgId} and conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox) and direction = 'out' and sender in ('agent','phone_app') and created_at >= ${since}) as msgs_human,
      (select count(*)::int from conversations where org_id = ${orgId} and not is_sandbox and handoff_at >= ${since}) as handoffs,
      (select count(*)::int from conversations c where c.org_id = ${orgId} and not c.is_sandbox and c.created_at >= ${since} and c.handoff_at is null
         and exists (select 1 from messages m where m.conversation_id = c.id and m.sender = 'ai' and m.status in ('sent','delivered','read'))) as ai_resolved,
      (select count(*)::int from quotes q where q.org_id = ${orgId} and not exists (select 1 from customers s where s.id = q.customer_id and s.is_sandbox) and q.created_at >= ${since}) as quotes,
      (select count(*)::int from orders where org_id = ${orgId} and created_at >= ${since} and status <> 'cancelled') as orders,
      (select count(*)::int from orders where org_id = ${orgId} and created_at >= ${since} and created_by_ai and status <> 'cancelled') as orders_ai,
      (select coalesce(sum(amount_cents),0)::bigint from payments where org_id = ${orgId} and status = 'paid' and paid_at >= ${since}) as revenue_paid,
      (select coalesce(sum(total_cents),0)::bigint from orders where org_id = ${orgId} and created_at >= ${since} and status not in ('cancelled','returned')) as revenue_orders,
      (select coalesce(sum(cost_micros),0)::bigint from usage_events where org_id = ${orgId} and kind <> 'whatsapp' and created_at >= ${since}) as ai_cost_micros,
      (select coalesce(sum(cost_micros),0)::bigint from usage_events where org_id = ${orgId} and kind = 'whatsapp' and created_at >= ${since}) as wa_cost_micros,
      (select max(currency) from usage_events where org_id = ${orgId} and kind = 'whatsapp') as wa_currency,
      (select count(*)::int from discount_requests where org_id = ${orgId} and status = 'pending' and conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox)) as pending_discounts`;

  // Tiempo de primera respuesta (mediana, segundos) a mensajes entrantes que abren hilo
  const [frt] = await sql`
    with firsts as (
      select m.conversation_id, m.created_at as at,
        (select min(o.created_at) from messages o where o.conversation_id = m.conversation_id and o.direction = 'out' and o.created_at > m.created_at and o.sender in ('ai','agent','phone_app')) as answered
      from messages m
      where m.org_id = ${orgId} and m.direction = 'in' and m.created_at >= ${since}
        and m.conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox)
        and not exists (select 1 from messages p where p.conversation_id = m.conversation_id and p.created_at < m.created_at and p.created_at > m.created_at - interval '6 hours'))
    select percentile_cont(0.5) within group (order by extract(epoch from answered - at)) as median_s,
           count(*) filter (where answered is null)::int as unanswered
    from firsts`;

  const daily = await sql`
    select to_char(d, 'YYYY-MM-DD') as day, coalesce(c.n, 0)::int as n
    from generate_series((now() at time zone ${tz})::date - (${days} - 1), (now() at time zone ${tz})::date, interval '1 day') d
    left join (select (created_at at time zone ${tz})::date as day, count(*) n from conversations where org_id = ${orgId} and not is_sandbox and created_at >= ${since} group by 1) c on c.day = d::date
    order by d`;

  const stages = await sql`select stage, count(*)::int n from customers where org_id = ${orgId} and not is_sandbox and erased_at is null group by stage`;
  const topProducts = await sql`
    select p.name, sum(oi.quantity)::int as units
    from order_items oi join orders o on o.id = oi.order_id join products p on p.id = oi.product_id
    where o.org_id = ${orgId} and o.created_at >= ${since} and o.status not in ('cancelled','returned')
    group by p.name order by units desc limit 5`;
  const handoffReasons = await sql`select handoff_reason as reason, count(*)::int n from conversations where org_id = ${orgId} and not is_sandbox and handoff_at >= ${since} and handoff_reason is not null group by 1 order by 2 desc`;
  const attention = await sql`
    select c.id, c.priority, c.handoff_reason, c.handoff_at, c.last_message_at, coalesce(cu.name, cu.profile_name, cu.wa_id) as customer
    from conversations c join customers cu on cu.id = c.customer_id
    where c.org_id = ${orgId} and not c.is_sandbox and c.status = 'open' and c.mode = 'manual' and c.handoff_reason is not null
    order by case c.priority when 'urgent' then 0 when 'high' then 1 else 2 end, c.handoff_at nulls last limit 6`;
  const health = await sql`
    select
      (select count(*)::int from messages where org_id = ${orgId} and conversation_id not in (select id from conversations where org_id = ${orgId} and is_sandbox) and direction = 'out' and status = 'failed' and created_at >= now() - interval '24 hours') as failed_24h,
      (select status from whatsapp_accounts where org_id = ${orgId} order by created_at limit 1) as wa_status,
      (select ai_monthly_budget_cents from organizations where id = ${orgId}) as ai_budget_cents,
      (select coalesce(sum(cost_micros),0)::bigint from usage_events where org_id = ${orgId} and kind <> 'whatsapp' and created_at >= date_trunc('month', now())) as ai_month_micros`;

  return { k, frt, daily, stages, topProducts, handoffReasons, attention, health: health[0] };
}
