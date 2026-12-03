import { platformAiEnabled } from "@/server/send-gate";
import { db, type DbLike } from "@/lib/db";
import { logger } from "@/lib/logger";
import { formatMoney } from "@/lib/money";
import { isWindowOpen } from "@/whatsapp/window";
import { queueAndSend } from "@/server/messaging";
import { notify } from "@/server/notifications";

export type TriggerEvent = "no_reply" | "quote_pending" | "payment_pending" | "reservation_expiring" | "back_in_stock" | "post_sale";

export const TRIGGER_LABELS: Record<TriggerEvent, string> = {
  no_reply: "El cliente no responde",
  quote_pending: "Presupuesto pendiente",
  payment_pending: "Pago pendiente",
  reservation_expiring: "Reserva a punto de caducar",
  back_in_stock: "Producto de interés vuelve a estar disponible",
  post_sale: "Seguimiento posventa",
};

export interface Condition {
  field: "customer.stage" | "customer.tags" | "customer.intent_score" | "customer.marketing_opt_in" | "conversation.mode" | "order.total_cents" | "quote.total_cents";
  op: "eq" | "neq" | "in" | "not_in" | "gte" | "lte" | "contains";
  value: unknown;
}

export type Action =
  | { type: "send_message"; text: string }
  | { type: "send_template"; name: string; language: string; body_params?: string[] }
  | { type: "set_stage"; value: string }
  | { type: "add_tag"; value: string }
  | { type: "notify_team"; text?: string }
  | { type: "assign_to"; user_id: string };

export interface AutomationRow {
  id: string;
  org_id: string;
  name: string;
  enabled: boolean;
  trigger: { event: TriggerEvent; delay_hours: number };
  conditions: Condition[];
  actions: Action[];
  quiet_hours: { start: string; end: string } | null;
  max_runs_per_customer: number;
  cooldown_hours: number;
  requires_marketing_consent: boolean;
}

export function evaluateCondition(c: Condition, ctx: Record<string, unknown>): boolean {
  const v = c.field.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), ctx);
  switch (c.op) {
    case "eq":
      return v === c.value;
    case "neq":
      return v !== c.value;
    case "in":
      return Array.isArray(c.value) && c.value.includes(v);
    case "not_in":
      return Array.isArray(c.value) && !c.value.includes(v);
    case "gte":
      return Number(v) >= Number(c.value);
    case "lte":
      return Number(v) <= Number(c.value);
    case "contains":
      return Array.isArray(v) ? v.includes(c.value) : String(v ?? "").includes(String(c.value));
  }
}

/** ¿Está la hora local dentro del horario de silencio? Devuelve cuándo termina. */
export function quietUntil(quiet: { start: string; end: string } | null, tz: string, now = new Date()): Date | null {
  if (!quiet) return null;
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  const inQuiet = quiet.start > quiet.end ? hm >= quiet.start || hm < quiet.end : hm >= quiet.start && hm < quiet.end;
  if (!inQuiet) return null;
  const [h, m] = quiet.end.split(":").map(Number);
  const [ch, cm] = hm.split(":").map(Number);
  let minutes = h * 60 + m - (ch * 60 + cm);
  if (minutes <= 0) minutes += 24 * 60;
  return new Date(now.getTime() + minutes * 60_000);
}

export function renderTemplate(text: string, vars: Record<string, string | undefined>): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k) => vars[k] ?? "").replace(/\s{2,}/g, " ").trim();
}

interface Candidate {
  customer_id: string;
  conversation_id: string;
  ref: string;
  order_total_cents?: number;
  quote_total_cents?: number;
  order_number?: string;
  quote_number?: string;
  product_name?: string;
  payment_url?: string;
}

/** Busca candidatos para un disparador (SQL determinista). */
async function candidates(a: AutomationRow, sql: DbLike): Promise<Candidate[]> {
  const h = a.trigger.delay_hours;
  switch (a.trigger.event) {
    case "no_reply":
      return (await sql`
        select c.customer_id, c.id as conversation_id, c.id::text || ':' || to_char(lm.created_at, 'YYYYMMDDHH24MISS') as ref
        from conversations c
        join lateral (select direction, sender, created_at from messages m where m.conversation_id = c.id and m.type <> 'reaction' order by created_at desc, (direction = 'in') desc, id desc limit 1) lm on true
        where c.org_id = ${a.org_id} and lm.direction = 'out' and lm.sender in ('ai','agent','phone_app')
          and lm.created_at < now() - make_interval(hours => ${h}) and lm.created_at > now() - make_interval(hours => ${h + 72})`) as unknown as Candidate[];
    case "quote_pending":
      return (await sql`
        select q.customer_id, q.conversation_id, q.id::text as ref, q.total_cents as quote_total_cents, q.number as quote_number
        from quotes q where q.org_id = ${a.org_id} and q.status = 'sent' and q.conversation_id is not null
          and q.created_at < now() - make_interval(hours => ${h}) and (q.valid_until is null or q.valid_until >= current_date)
          and not exists (select 1 from orders o where o.quote_id = q.id)`) as unknown as Candidate[];
    case "payment_pending":
      return (await sql`
        select o.customer_id, o.conversation_id, o.id::text as ref, o.total_cents as order_total_cents, o.number as order_number,
          (select url from payments p where p.order_id = o.id and p.status = 'pending' order by created_at desc limit 1) as payment_url
        from orders o where o.org_id = ${a.org_id} and o.status = 'pending_payment' and o.conversation_id is not null
          and o.created_at < now() - make_interval(hours => ${h})`) as unknown as Candidate[];
    case "reservation_expiring":
      return (await sql`
        select r.customer_id, c.id as conversation_id, r.id::text as ref, p.name as product_name
        from reservations r join products p on p.id = r.product_id
        join conversations c on c.customer_id = r.customer_id
        where r.org_id = ${a.org_id} and r.status = 'active' and r.expires_at > now() and r.expires_at < now() + make_interval(hours => ${h})`) as unknown as Candidate[];
    case "back_in_stock":
      return (await sql`
        select s.customer_id, c.id as conversation_id, s.id::text as ref, p.name as product_name
        from stock_alerts s join products p on p.id = s.product_id
        left join product_variants v on v.id = s.variant_id
        join conversations c on c.customer_id = s.customer_id
        where s.org_id = ${a.org_id} and s.notified_at is null and p.active and p.deleted_at is null
          and (case when s.variant_id is null then p.stock else v.stock end) > 0`) as unknown as Candidate[];
    case "post_sale":
      return (await sql`
        select o.customer_id, o.conversation_id, o.id::text as ref, o.number as order_number, o.total_cents as order_total_cents
        from orders o join order_events e on e.order_id = o.id and e.status = 'delivered'
        where o.org_id = ${a.org_id} and o.status = 'delivered' and o.conversation_id is not null
          and e.created_at < now() - make_interval(hours => ${h}) and e.created_at > now() - make_interval(hours => ${h + 24 * 14})`) as unknown as Candidate[];
  }
}

/** Programa ejecuciones para todas las automatizaciones activas (idempotente por dedupe_key). */
export async function scheduleAutomations(sql: DbLike = db()): Promise<number> {
  const autos = (await sql`select * from automations where enabled`) as unknown as AutomationRow[];
  let scheduled = 0;
  for (const a of autos) {
    try {
      for (const c of await candidates(a, sql)) {
        const r = await sql`insert into automation_runs(org_id, automation_id, customer_id, conversation_id, dedupe_key, scheduled_for)
          values (${a.org_id}, ${a.id}, ${c.customer_id}, ${c.conversation_id}, ${`${a.id}:${c.ref}`}, now())
          on conflict (org_id, dedupe_key) do nothing returning id`;
        scheduled += r.length;
      }
    } catch (e) {
      logger.error({ err: e, automation: a.id }, "Error programando automatización");
    }
  }
  return scheduled;
}

/** Ejecuta las ejecuciones vencidas respetando consentimiento, bajas, silencio y anti-spam. */
export async function executeDueRuns(limit = 100, sql: DbLike = db()): Promise<{ done: number; skipped: number; rescheduled: number }> {
  const stats = { done: 0, skipped: 0, rescheduled: 0 };
  const runs = await sql`
    update automation_runs set status = 'scheduled', executed_at = now()
    where id in (select id from automation_runs where status = 'scheduled' and scheduled_for <= now() and (executed_at is null or executed_at < now() - interval '2 minutes')
                 order by scheduled_for limit ${limit} for update skip locked)
    returning *`;
  for (const run of runs) {
    const finish = async (status: "done" | "skipped" | "failed", result: string) => {
      await sql`update automation_runs set status = ${status}, result = ${result}, executed_at = now() where id = ${run.id}`;
      if (status === "done") stats.done++;
      else stats.skipped++;
    };
    try {
      const [a] = (await sql`select * from automations where id = ${run.automation_id}`) as unknown as AutomationRow[];
      if (!a?.enabled) {
        await finish("skipped", "automatización desactivada");
        continue;
      }
      const [cust] = await sql`select * from customers where id = ${run.customer_id}`;
      const [conv] = await sql`select * from conversations where id = ${run.conversation_id}`;
      const [org] = await sql`select timezone, currency, status, ai_enabled from organizations where id = ${run.org_id}`;
      if (!cust || !conv || cust.erased_at || org.status !== "active") {
        await finish("skipped", "cliente o conversación no disponible");
        continue;
      }
      const sends = a.actions.some((x) => x.type === "send_message" || x.type === "send_template");
      if (conv.is_sandbox) {
        await finish("skipped", "conversación de prueba");
        continue;
      }
      if (sends && (!org.ai_enabled || !(await platformAiEnabled(sql)))) {
        await finish("skipped", "parada de emergencia activa");
        continue;
      }
      if (sends && cust.opted_out_at) {
        await finish("skipped", "el cliente se dio de baja");
        continue;
      }
      if (sends && a.requires_marketing_consent && !cust.marketing_opt_in) {
        await finish("skipped", "sin consentimiento comercial");
        continue;
      }
      if (sends && conv.mode === "manual") {
        await finish("skipped", "conversación atendida por un humano");
        continue;
      }
      const ref = run.dedupe_key.split(":").slice(1).join(":");
      const ctxRow = await contextFor(a, ref, sql);
      const evalCtx = { customer: cust, conversation: conv, order: ctxRow, quote: ctxRow };
      if (!a.conditions.every((c) => evaluateCondition(c, evalCtx))) {
        await finish("skipped", "no cumple las condiciones");
        continue;
      }
      const [{ n: prevRuns }] = await sql`select count(*)::int as n from automation_runs where automation_id = ${a.id} and customer_id = ${cust.id} and status = 'done'`;
      if (prevRuns >= a.max_runs_per_customer) {
        await finish("skipped", "máximo de ejecuciones por cliente");
        continue;
      }
      const [{ n: recent }] = await sql`select count(*)::int as n from automation_runs where automation_id = ${a.id} and customer_id = ${cust.id} and status = 'done' and executed_at > now() - make_interval(hours => ${a.cooldown_hours})`;
      if (recent > 0) {
        await finish("skipped", "periodo de enfriamiento");
        continue;
      }
      if (sends) {
        // Anti-spam global: máximo un mensaje automático por cliente cada 24 h
        const [{ n: autoMsgs }] = await sql`select count(*)::int as n from messages where conversation_id = ${conv.id} and sender = 'automation' and created_at > now() - interval '24 hours'`;
        if (autoMsgs > 0) {
          await sql`update automation_runs set scheduled_for = now() + interval '24 hours', executed_at = null where id = ${run.id}`;
          stats.rescheduled++;
          continue;
        }
        const until = quietUntil(a.quiet_hours, org.timezone);
        if (until) {
          await sql`update automation_runs set scheduled_for = ${until}, executed_at = null where id = ${run.id}`;
          stats.rescheduled++;
          continue;
        }
      }
      const vars: Record<string, string | undefined> = {
        nombre: (cust.name ?? cust.profile_name ?? "").split(" ")[0] || undefined,
        pedido: ctxRow?.order_number,
        presupuesto: ctxRow?.quote_number,
        importe: ctxRow?.total_cents != null ? formatMoney(ctxRow.total_cents, org.currency) : undefined,
        enlace_pago: ctxRow?.payment_url ?? undefined,
        producto: ctxRow?.product_name,
      };
      const windowOpen = isWindowOpen(conv.last_inbound_at);
      const results: string[] = [];
      for (const act of a.actions) {
        switch (act.type) {
          case "send_message":
            if (!windowOpen) {
              results.push("mensaje libre omitido: ventana de 24 h cerrada (añade una plantilla)");
              break;
            }
            await queueAndSend([{ orgId: a.org_id, conversationId: conv.id, sender: "automation", body: renderTemplate(act.text, vars), idempotencyKey: `auto:${run.id}:${a.actions.indexOf(act)}` }]);
            results.push("mensaje enviado");
            break;
          case "send_template": {
            const [tpl] = await sql`select status from message_templates where org_id = ${a.org_id} and name = ${act.name} and language = ${act.language}`;
            if (tpl && tpl.status !== "APPROVED") {
              results.push(`plantilla ${act.name} no aprobada (${tpl.status})`);
              break;
            }
            const params = (act.body_params ?? []).map((p) => ({ type: "text", text: renderTemplate(p, vars) || "-" }));
            await queueAndSend([
              {
                orgId: a.org_id,
                conversationId: conv.id,
                sender: "automation",
                type: "template",
                body: `[Plantilla ${act.name}]`,
                template: { name: act.name, language: act.language, components: params.length ? [{ type: "body", parameters: params }] : undefined },
                idempotencyKey: `auto:${run.id}:${a.actions.indexOf(act)}`,
              },
            ]);
            results.push(`plantilla ${act.name} enviada`);
            break;
          }
          case "set_stage":
            await sql`update customers set stage = ${act.value} where id = ${cust.id}`;
            results.push(`etapa → ${act.value}`);
            break;
          case "add_tag":
            await sql`update customers set tags = array(select distinct unnest(tags || ${[act.value]}::text[])) where id = ${cust.id}`;
            results.push(`etiqueta ${act.value}`);
            break;
          case "notify_team":
            await notify({ orgId: a.org_id, kind: "automation", title: `Automatización: ${a.name}`, body: renderTemplate(act.text ?? `Revisar a ${vars.nombre ?? "cliente"}`, vars), conversationId: conv.id, link: `/inbox/${conv.id}` });
            results.push("equipo avisado");
            break;
          case "assign_to":
            await sql`update conversations set assigned_to = ${act.user_id} where id = ${conv.id}`;
            results.push("asignada");
            break;
        }
      }
      if (a.trigger.event === "back_in_stock") await sql`update stock_alerts set notified_at = now() where id::text = ${ref}`;
      await finish("done", results.join("; ") || "sin acciones");
    } catch (e) {
      logger.error({ err: e, run: run.id }, "Error ejecutando automatización");
      await finish("failed", (e as Error).message);
    }
  }
  return stats;
}

async function contextFor(a: AutomationRow, ref: string, sql: DbLike): Promise<Record<string, any> | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (a.trigger.event) {
    case "quote_pending": {
      const [q] = await sql`select number as quote_number, total_cents from quotes where id::text = ${ref}`;
      return q ?? null;
    }
    case "payment_pending":
    case "post_sale": {
      const [o] = await sql`select o.number as order_number, o.total_cents, (select url from payments p where p.order_id = o.id and p.status = 'pending' order by created_at desc limit 1) as payment_url from orders o where o.id::text = ${ref}`;
      return o ?? null;
    }
    case "back_in_stock": {
      const [s] = await sql`select p.name as product_name from stock_alerts s join products p on p.id = s.product_id where s.id::text = ${ref}`;
      return s ?? null;
    }
    case "reservation_expiring": {
      const [r] = await sql`select p.name as product_name from reservations r join products p on p.id = r.product_id where r.id::text = ${ref}`;
      return r ?? null;
    }
    default:
      return null;
  }
}

/** Automatizaciones de ejemplo (desactivadas) para nuevas empresas. */
export const DEFAULT_AUTOMATIONS: Omit<AutomationRow, "id" | "org_id">[] = [
  {
    name: "Recuperar clientes que no responden",
    enabled: false,
    trigger: { event: "no_reply", delay_hours: 20 },
    conditions: [{ field: "customer.stage", op: "in", value: ["interested", "high_intent", "negotiating", "awaiting_reply"] }],
    actions: [{ type: "send_message", text: "Hola {{nombre}}, ¿pudiste pensarlo? Si te ayuda, te resuelvo cualquier duda o te paso más opciones 🙂" }],
    quiet_hours: { start: "21:00", end: "09:30" },
    max_runs_per_customer: 1,
    cooldown_hours: 72,
    requires_marketing_consent: false,
  },
  {
    name: "Presupuesto pendiente",
    enabled: false,
    trigger: { event: "quote_pending", delay_hours: 48 },
    conditions: [],
    actions: [{ type: "send_message", text: "Hola {{nombre}}, te recuerdo que tu presupuesto {{presupuesto}} ({{importe}}) sigue vigente. ¿Quieres que lo dejemos preparado?" }],
    quiet_hours: { start: "21:00", end: "09:30" },
    max_runs_per_customer: 1,
    cooldown_hours: 72,
    requires_marketing_consent: false,
  },
  {
    name: "Pago pendiente",
    enabled: false,
    trigger: { event: "payment_pending", delay_hours: 6 },
    conditions: [],
    actions: [{ type: "send_message", text: "Hola {{nombre}}, tu pedido {{pedido}} está reservado a falta del pago ({{importe}}). Aquí tienes el enlace seguro: {{enlace_pago}}" }],
    quiet_hours: { start: "21:00", end: "09:30" },
    max_runs_per_customer: 1,
    cooldown_hours: 24,
    requires_marketing_consent: false,
  },
  {
    name: "Aviso de reposición",
    enabled: false,
    trigger: { event: "back_in_stock", delay_hours: 0 },
    conditions: [],
    actions: [{ type: "send_template", name: "aviso_reposicion", language: "es", body_params: ["{{nombre}}", "{{producto}}"] }],
    quiet_hours: { start: "21:00", end: "09:30" },
    max_runs_per_customer: 3,
    cooldown_hours: 24,
    requires_marketing_consent: false,
  },
  {
    name: "Seguimiento posventa",
    enabled: false,
    trigger: { event: "post_sale", delay_hours: 72 },
    conditions: [],
    actions: [{ type: "send_template", name: "posventa_valoracion", language: "es", body_params: ["{{nombre}}", "{{pedido}}"] }],
    quiet_hours: { start: "21:00", end: "09:30" },
    max_runs_per_customer: 1,
    cooldown_hours: 720,
    requires_marketing_consent: true,
  },
];
