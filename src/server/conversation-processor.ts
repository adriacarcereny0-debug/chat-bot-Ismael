import { db, type Tx } from "@/lib/db";
import { logger } from "@/lib/logger";
import { formatMoney } from "@/lib/money";
import { withLock } from "@/lib/redis";
import { splitForWhatsApp } from "@/lib/text";
import { runAgent, type HistoryMessage } from "@/ai/agent";
import { ProviderError } from "@/ai/providers";
import type { AiSettingsRow, OrgRow } from "@/ai/prompt";
import type { SalesState } from "@/ai/tools";
import { classifyStage, intentScore, type Stage, type StageSignals } from "@/domain/crm/classifier";
import { detectHandoff, HANDOFF_LABELS, type HandoffReason } from "@/domain/handoff/detector";
import { detectInjection } from "@/domain/security/injection";
import { enqueueConversation, enqueueOutbound } from "@/queue/queues";
import { accountById, clientFor } from "./whatsapp-accounts";
import { notify } from "./notifications";
import { audit } from "./audit";
import { dailyAiSpendCents, monthlyAiSpendCents, recordUsage } from "./usage";
import { platformAiEnabled } from "./send-gate";
import { chooseTier, TIER_HISTORY } from "@/ai/routing";
import { directAnswer } from "@/domain/direct-answers";
import { queueMessage } from "./messaging";
import { RetryLater } from "./errors";

export { RetryLater };

/** Con resumen de la conversación hacen falta menos mensajes literales. */
const HISTORY_WITH_SUMMARY = 10;
const MEDIA_WAIT_MS = 90_000;

const HANDOFF_MESSAGES: Record<string, string> = {
  es: "Te paso con un compañero del equipo, que te responde en cuanto pueda 🙂",
  ca: "Et passo amb un company de l'equip, que et respondrà tan aviat com pugui 🙂",
  en: "I'm passing you to a member of our team, who will reply as soon as possible 🙂",
  fr: "Je vous mets en relation avec un collègue, qui vous répondra dès que possible 🙂",
  pt: "Vou passar a conversa a um colega da equipa, que responde assim que possível 🙂",
  it: "Ti passo a un collega del team, che ti risponderà il prima possibile 🙂",
  de: "Ich gebe dich an eine Kollegin oder einen Kollegen weiter, die/der so schnell wie möglich antwortet 🙂",
};

function localTime(tz: string, d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { day: get("weekday").toLowerCase().slice(0, 3), hm: `${get("hour")}:${get("minute")}` };
}

export function withinBusinessHours(hours: AiSettingsRow["business_hours"], tz: string, d = new Date()): boolean {
  const { day, hm } = localTime(tz, d);
  return (hours[day] ?? []).some(([a, b]) => hm >= a && hm < b);
}

async function computeSignals(orgId: string, customerId: string, conversationId: string, state: SalesState): Promise<StageSignals> {
  const sql = db();
  const [c] = await sql`
    select
      (select count(*) from messages where conversation_id = ${conversationId} and direction = 'in')::int as inbound,
      (select count(*) from orders where customer_id = ${customerId} and payment_status = 'paid')::int as paid,
      (select count(*) from orders where customer_id = ${customerId} and status in ('pending_payment','pending_confirmation'))::int as pending,
      (select count(*) from quotes where customer_id = ${customerId} and status in ('sent','accepted'))::int as quotes,
      (select extract(epoch from now() - max(created_at)) / 3600 from messages where conversation_id = ${conversationId} and direction = 'in') as hours_in,
      (select direction from messages where conversation_id = ${conversationId} order by created_at desc, (direction = 'in') desc limit 1) as last_dir`;
  const s = state.signals ?? {};
  return {
    inboundCount: c.inbound,
    productsViewed: state.shown?.length ?? 0,
    askedPriceOrStock: !!s.productsViewed,
    askedShippingOrDelivery: !!s.askedShipping,
    providedPostalCodeOrAddress: !!s.providedPostalCode || !!state.lastPostalCode,
    requestedDiscount: !!s.requestedDiscount,
    quoteSent: c.quotes > 0,
    orderPendingPayment: c.pending > 0,
    paidOrders: c.paid,
    hoursSinceLastInbound: c.hours_in === null ? null : Number(c.hours_in),
    lastMessageFromBusiness: c.last_dir === "out",
    explicitlyNotInterested: !!s.notInterested,
  };
}

/** Comprueba los límites diario y mensual. Avisa una vez al día al pasar del 80 %. */
async function checkBudgets(orgId: string, org: { timezone: string; ai_daily_budget_cents: number; ai_monthly_budget_cents: number }): Promise<{ exceeded: "diario" | "mensual" | null }> {
  const [day, month] = await Promise.all([dailyAiSpendCents(orgId, org.timezone), monthlyAiSpendCents(orgId)]);
  const exceeded = month >= org.ai_monthly_budget_cents ? "mensual" : day >= org.ai_daily_budget_cents ? "diario" : null;
  const near = !exceeded && (month >= org.ai_monthly_budget_cents * 0.8 || day >= org.ai_daily_budget_cents * 0.8);
  if (exceeded || near) {
    const kind = exceeded ? "budget_exceeded" : "budget_warning";
    const [already] = await db()`select 1 from notifications where org_id = ${orgId} and kind = ${kind} and created_at > now() - interval '20 hours' limit 1`;
    if (!already) {
      await notify({
        orgId,
        kind,
        priority: exceeded ? "urgent" : "high",
        title: exceeded ? `Límite ${exceeded} de gasto de IA alcanzado` : "El gasto de IA supera el 80 % del límite",
        body: `Hoy: ${(day / 100).toFixed(2)} $ de ${(org.ai_daily_budget_cents / 100).toFixed(2)} $ · Mes: ${(month / 100).toFixed(2)} $ de ${(org.ai_monthly_budget_cents / 100).toFixed(2)} $.${exceeded ? " Las conversaciones nuevas pasan a atención humana." : ""}`,
        link: "/settings/safety",
      });
    }
  }
  return { exceeded };
}

export async function refreshCustomerStage(orgId: string, customerId: string, conversationId: string, state: SalesState) {
  const sql = db();
  const [cust] = await sql`select stage, stage_locked from customers where id = ${customerId} and org_id = ${orgId}`;
  if (!cust || cust.stage_locked) return;
  const signals = await computeSignals(orgId, customerId, conversationId, state);
  const next = classifyStage(cust.stage as Stage, signals);
  await sql`update customers set stage = ${next}, intent_score = ${intentScore(signals)} where id = ${customerId}`;
}

async function applyHandoff(tx: Tx, orgId: string, conversationId: string, reason: HandoffReason | string, summary: string, priority: "high" | "urgent") {
  await tx`update conversations set mode = 'manual', priority = ${priority}, handoff_reason = ${reason}, handoff_at = now(), status = 'open' where id = ${conversationId}`;
  await tx`update ai_drafts set status = 'superseded' where conversation_id = ${conversationId} and status = 'pending'`;
  await notify(
    {
      orgId,
      kind: "handoff",
      priority,
      title: `Atención humana: ${HANDOFF_LABELS[reason as HandoffReason] ?? reason}`,
      body: summary,
      conversationId,
      link: `/inbox/${conversationId}`,
    },
    tx,
  );
}

/**
 * Procesa los mensajes pendientes de una conversación. Una sola ejecución
 * simultánea por conversación (cerrojo en Redis) => sin mezclas ni duplicados.
 */
export async function processConversation(conversationId: string): Promise<{ status: string }> {
  const res = await withLock(`lock:conv:${conversationId}`, 180_000, () => processLocked(conversationId));
  if (!res.acquired) throw new RetryLater(4000, "Conversación en proceso");
  return res.value!;
}

async function processLocked(conversationId: string): Promise<{ status: string }> {
  const sql = db();
  const [conv] = await sql`select * from conversations where id = ${conversationId}`;
  if (!conv) return { status: "missing" };
  const orgId: string = conv.org_id;
  const pending = (await sql`select * from messages where conversation_id = ${conversationId} and direction = 'in' and processed_at is null order by created_at`) as unknown as (HistoryMessage & {
    id: string;
    wa_message_id: string;
    media: { status?: string } | null;
  })[];
  if (!pending.length) return { status: "nothing" };
  const markProcessed = (tx: typeof sql | Tx = sql) => tx`update messages set processed_at = now() where id = any(${pending.map((p) => p.id)}::uuid[])`;

  // Espera a que terminen transcripciones / descripciones de imágenes
  const waitingMedia = pending.filter((p) => p.media?.status === "pending" && Date.now() - new Date(p.created_at).getTime() < MEDIA_WAIT_MS);
  if (waitingMedia.length) throw new RetryLater(3000, "Esperando procesamiento de medios");

  const [org] = await sql`select * from organizations where id = ${orgId}`;
  if (org.status !== "active") {
    await markProcessed();
    return { status: "org_inactive" };
  }
  const [settings] = (await sql`select a.*, n.special_conditions from ai_settings a left join negotiation_settings n on n.org_id = a.org_id where a.org_id = ${orgId}`) as unknown as AiSettingsRow[];
  const [customer] = await sql`select * from customers where id = ${conv.customer_id}`;
  const account = await accountById(conv.whatsapp_account_id);

  if (conv.mode === "manual" || (conv.ai_paused_until && new Date(conv.ai_paused_until) > new Date())) {
    await markProcessed();
    return { status: "manual" };
  }

  // Baja: sólo se atiende si el cliente vuelve a escribir DESPUÉS de darse de baja
  if (customer.opted_out_at && !pending.some((p) => new Date(p.created_at) > new Date(customer.opted_out_at))) {
    await markProcessed();
    return { status: "opted_out" };
  }

  // Parada de emergencia (empresa o plataforma): ningún mensaje automático; atiende una persona
  if (!org.ai_enabled || !(await platformAiEnabled(sql))) {
    await sql.begin(async (tx: Tx) => {
      await applyHandoff(tx, orgId, conversationId, "ai_disabled", "La IA está detenida por la parada de emergencia. Responde manualmente.", "high");
      await markProcessed(tx);
    });
    return { status: "ai_disabled" };
  }

  const text = pending.map((p) => [p.body, p.transcript].filter(Boolean).join(" ")).join("\n");
  const rules = settings.handoff_rules as Record<string, boolean | number | null>;
  const language: string = customer.language ?? conv.language ?? "es";

  // 1) Detección determinista de transferencia (funciona aunque la IA falle)
  const det = detectHandoff(text);
  const ruleFor: Record<string, string> = { human_request: "on_human_request", complaint: "on_complaint", return_request: "on_return", payment_issue: "on_payment_issue", angry_customer: "on_angry" };
  if (det && rules[ruleFor[det.reason]] !== false) {
    await sql.begin(async (tx: Tx) => {
      await applyHandoff(tx, orgId, conversationId, det.reason, `Último mensaje: «${text.slice(0, 280)}»`, det.reason === "human_request" ? "high" : "urgent");
      if (conv.mode === "auto") {
        await queueMessage({ orgId, conversationId, sender: "ai", body: HANDOFF_MESSAGES[language] ?? HANDOFF_MESSAGES.es, idempotencyKey: `handoff:${pending[pending.length - 1].id}` }, tx);
      }
      await markProcessed(tx);
    });
    if (conv.mode === "auto") await enqueueOutbound(conversationId);
    await audit({ orgId, actorType: "system", action: "conversation.handoff", entity: "conversation", entityId: conversationId, data: { reason: det.reason, deterministic: true } });
    return { status: `handoff:${det.reason}` };
  }

  // 2) Límites de gasto de IA (diario y mensual) con aviso previo al 80 %
  const budget = await checkBudgets(orgId, org as unknown as { timezone: string; ai_daily_budget_cents: number; ai_monthly_budget_cents: number });
  if (budget.exceeded) {
    await sql.begin(async (tx: Tx) => {
      await applyHandoff(tx, orgId, conversationId, "budget_exceeded", `Se ha alcanzado el límite ${budget.exceeded} de gasto de IA. Atiende manualmente o amplía el límite en Ajustes → Seguridad comercial.`, "high");
      await markProcessed(tx);
    });
    return { status: "budget_exceeded" };
  }

  const hours = withinBusinessHours(settings.business_hours, org.timezone);
  const mode: "auto" | "copilot" = conv.mode === "copilot" || (settings.ai_outside_hours_only && hours) ? "copilot" : "auto";
  // El simulador del panel nunca usa WhatsApp
  const isSandbox = !!conv.is_sandbox;

  if (mode === "auto" && !isSandbox && account?.status === "connected") {
    // Doble check azul + "escribiendo…" mientras la IA prepara la respuesta
    void clientFor(account).markReadWithTyping(pending[pending.length - 1].wa_message_id).catch(() => {});
  }
  const [{ n: outCount }] = await sql`select count(*)::int as n from messages where conversation_id = ${conversationId} and direction = 'out' and sender in ('ai','agent','phone_app') and status not in ('failed','cancelled')`;
  const lastId0 = pending[pending.length - 1].id;

  // 3) Respuestas directas desde la base de datos (sin IA, coste cero)
  const onlyText = pending.every((p) => p.type === "text");
  if (mode === "auto" && settings.direct_answers !== false && onlyText) {
    const [lastOut] = await sql`select body from messages where conversation_id = ${conversationId} and direction = 'out' and status not in ('failed','cancelled') order by created_at desc limit 1`;
    const direct = await directAnswer({
      orgId,
      text,
      language: customer.language ?? conv.language ?? null,
      firstContact: outCount === 0,
      lastOutboundText: lastOut?.body ?? null,
      orgName: org.name,
      assistantName: settings.assistant_name,
      greetingMessage: settings.greeting_message ?? null,
      storeHours: org.store_hours_text,
      storeAddress: org.store_address,
    });
    if (direct) {
      await sql.begin(async (tx: Tx) => {
        await queueMessage({ orgId, conversationId, sender: "ai", body: direct.body, idempotencyKey: `reply:${lastId0}:0`, aiMeta: { direct: direct.kind, tier: "direct" } }, tx);
        await markProcessed(tx);
      });
      await recordUsage({ orgId, kind: "llm", provider: "direct", model: null, costMicros: 0, conversationId, tier: "direct", meta: { kind: direct.kind } });
      await enqueueOutbound(conversationId);
      return { status: `direct:${direct.kind}` };
    }
  }

  // 4) Nivel de modelo según la complejidad del turno
  const salesState0 = (conv.sales_state ?? {}) as SalesState;
  const [deal] = await sql`select
      (select count(*) from quotes where conversation_id = ${conversationId} and status in ('draft','sent','pending_approval'))::int +
      (select count(*) from orders where conversation_id = ${conversationId} and status in ('pending_payment','pending_confirmation'))::int as n`;
  const route = chooseTier({
    text,
    hasImage: pending.some((p) => p.type === "image" || p.type === "sticker"),
    hasAudio: pending.some((p) => p.type === "audio"),
    stage: customer.stage,
    cartItems: salesState0.offer?.items?.length ?? 0,
    negotiationInProgress: (salesState0.concessions ?? 0) > 0 || !!salesState0.offer,
    injectionSuspected: detectInjection(text),
    firstContact: outCount === 0,
    openDeal: deal.n > 0,
  });
  const historyLimit = conv.summary ? Math.min(TIER_HISTORY[route.tier], HISTORY_WITH_SUMMARY) : TIER_HISTORY[route.tier];

  await sql`update conversations set ai_status = 'thinking' where id = ${conversationId}`;

  const history = (await sql`
    select direction, sender, type, body, transcript, created_at, ai_meta from (
      select * from messages where conversation_id = ${conversationId} and (direction = 'out' or processed_at is not null)
        and status not in ('failed','cancelled') and type <> 'reaction' and created_at <= ${pending[0].created_at}
      order by created_at desc limit ${historyLimit}) h order by created_at`) as unknown as HistoryMessage[];
  const nowLocal = new Intl.DateTimeFormat("es-ES", { timeZone: org.timezone, dateStyle: "full", timeStyle: "short" }).format(new Date());

  let outcome;
  try {
    outcome = await runAgent({
      orgId,
      conversationId,
      customerId: customer.id,
      mode,
      settings,
      org: org as unknown as OrgRow,
      history,
      pending,
      salesState: salesState0,
      tier: route.tier,
      context: {
        nowLocal,
        withinBusinessHours: hours,
        afterHoursNote: settings.after_hours_note,
        firstContact: outCount === 0,
        customer: {
          name: customer.name ?? customer.profile_name,
          stage: customer.stage,
          budgetMin: customer.budget_min_cents,
          budgetMax: customer.budget_max_cents,
          interests: (customer.interests ?? []) as { name: string }[],
          language: customer.language,
        },
        summary: conv.summary,
        injectionSuspected: detectInjection(text),
      },
    });
  } catch (e) {
    await sql`update conversations set ai_status = 'error' where id = ${conversationId}`;
    if (e instanceof ProviderError && e.retryable) throw e; // BullMQ reintenta con backoff
    logger.error({ err: e, conversationId }, "Fallo del motor de IA");
    await sql.begin(async (tx: Tx) => {
      await applyHandoff(tx, orgId, conversationId, "ai_error", `El asistente no pudo responder: ${(e as Error).message}`, "urgent");
      await markProcessed(tx);
    });
    return { status: "ai_error" };
  }

  if (detectInjection(text)) {
    await audit({ orgId, actorType: "ai", action: "security.prompt_injection_detected", entity: "conversation", entityId: conversationId, data: { text: text.slice(0, 500) } });
  }

  // 3) Aplicar resultado de forma atómica
  const lastId = pending[pending.length - 1].id;
  let queued = false;
  await sql.begin(async (tx: Tx) => {
    // ¿Ha intervenido un humano mientras la IA pensaba? => no enviar nada
    const [fresh] = await tx`select mode from conversations where id = ${conversationId} for update`;
    const humanTookOver = fresh.mode === "manual";

    const p = outcome.customerPatch;
    if (Object.keys(p).length) {
      let interests = (customer.interests ?? []) as { product_id: string; name: string; at: string }[];
      if (Array.isArray(p.interest_ids)) {
        const prods = await tx`select id, name from products where org_id = ${orgId} and id::text = any(${p.interest_ids as string[]})`;
        for (const pr of prods) if (!interests.some((i) => i.product_id === pr.id)) interests = [...interests, { product_id: pr.id, name: pr.name, at: new Date().toISOString() }].slice(-15);
      }
      await tx`update customers set
          name = coalesce(${(p.name as string) ?? null}, name),
          language = coalesce(${(p.language as string) ?? null}, language),
          email = coalesce(${(p.email as string) ?? null}, email),
          budget_min_cents = coalesce(${(p.budget_min_cents as number) ?? null}, budget_min_cents),
          budget_max_cents = coalesce(${(p.budget_max_cents as number) ?? null}, budget_max_cents),
          interests = ${tx.json(interests as never)}
        where id = ${customer.id}`;
    }
    await tx`update conversations set sales_state = ${tx.json(outcome.salesState as never)}, ai_status = 'idle',
               language = coalesce(${(p.language as string) ?? null}, language) where id = ${conversationId}`;

    if (!humanTookOver && outcome.reply) {
      const meta = { tools: outcome.toolLog, model: outcome.usage.model, tier: outcome.tier, route: route.reason, escalated: outcome.escalated, tokens_in: outcome.usage.inputTokens, tokens_out: outcome.usage.outputTokens, cached: outcome.usage.cachedTokens, guard: outcome.guard };
      if (mode === "auto") {
        const parts = splitForWhatsApp(outcome.reply, Math.max(settings.max_reply_chars, 300));
        for (const [i, part] of parts.entries()) {
          await queueMessage({ orgId, conversationId, sender: "ai", body: part, idempotencyKey: `reply:${lastId}:${i}`, aiMeta: i === 0 ? meta : undefined }, tx);
        }
        for (const m of outcome.media) {
          const [prod] = await tx`select name, reference from products where id = ${m.productId}`;
          const shown = outcome.salesState.shown?.find((s) => s.id === m.productId);
          for (const [j, mediaId] of m.mediaIds.entries()) {
            const [pm] = await tx`select kind from product_media where id = ${mediaId}`;
            await queueMessage(
              {
                orgId,
                conversationId,
                sender: "ai",
                type: pm.kind === "video" ? "video" : pm.kind === "document" ? "document" : "image",
                body: j === 0 ? `${prod.name}${shown ? ` · ${formatMoney(shown.price, org.currency)}` : ""}` : null,
                media: { product_media_id: mediaId },
                idempotencyKey: `media:${lastId}:${mediaId}`,
              },
              tx,
            );
          }
        }
        queued = true;
      } else {
        await tx`update ai_drafts set status = 'superseded' where conversation_id = ${conversationId} and status = 'pending'`;
        await tx`insert into ai_drafts(org_id, conversation_id, body, attachments) values (${orgId}, ${conversationId}, ${outcome.reply}, ${tx.json(outcome.media as never)})`;
        await notify({ orgId, kind: "draft_ready", title: "Respuesta sugerida lista para revisar", body: outcome.reply.slice(0, 140), conversationId, link: `/inbox/${conversationId}` }, tx);
      }
    }
    if (outcome.handoff) await applyHandoff(tx, orgId, conversationId, outcome.handoff.reason, outcome.handoff.summary, outcome.handoff.priority);
    await markProcessed(tx);
  });

  if (queued) await enqueueOutbound(conversationId);
  await refreshCustomerStage(orgId, customer.id, conversationId, outcome.salesState);
  if (outcome.handoff) await audit({ orgId, actorType: "ai", action: "conversation.handoff", entity: "conversation", entityId: conversationId, data: outcome.handoff });

  // Mensajes que llegaron mientras se procesaba => nueva pasada
  const [more] = await sql`select count(*)::int as n from messages where conversation_id = ${conversationId} and direction = 'in' and processed_at is null`;
  if (more.n > 0) await enqueueConversation(conversationId, 1000, { force: true });
  return { status: outcome.handoff ? `handoff:${outcome.handoff.reason}` : mode };
}

/** La IA no pudo responder tras agotar los reintentos: pasa a una persona para no dejar al cliente sin respuesta. */
export async function giveUpConversation(conversationId: string, reason: string): Promise<void> {
  const [c] = await db()`update conversations set mode = 'manual', priority = 'urgent', handoff_reason = 'ai_error', handoff_at = now(), ai_status = 'error'
    where id = ${conversationId} and mode <> 'manual' returning org_id`;
  if (c) await notify({ orgId: c.org_id, kind: "handoff", priority: "urgent", title: "La IA no está disponible", body: `No se pudo responder tras varios intentos: ${reason}`, conversationId, link: `/inbox/${conversationId}` });
}
