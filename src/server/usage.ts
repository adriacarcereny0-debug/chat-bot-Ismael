import { db, type DbLike } from "@/lib/db";

/**
 * Tarifas por millón de tokens (USD). Fuente: documentación oficial de cada proveedor
 * (Anthropic: tabla de modelos vigente en 2026-11). Editable sin tocar código de negocio.
 */
export const LLM_PRICING: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  // OpenAI (developers.openai.com/api/docs/pricing, tarifa estándar, verificado 2026-12)
  "gpt-5-nano": { input: 0.05, output: 0.4, cacheRead: 0.005 },
  "gpt-5-mini": { input: 0.25, output: 2, cacheRead: 0.025 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cacheRead: 0.075 },
};

/** Modelo desconocido: se aplica la tarifa conocida más cara para que el límite de gasto nunca se quede corto. */
const UNKNOWN_MODEL_PRICING = { input: 8, output: 40, cacheRead: 0.2 };

/** Identificadores con sufijo de fecha o versión (p. ej. "claude-sonnet-5-5-20261001"). */
function pricingFor(model: string) {
  if (LLM_PRICING[model]) return LLM_PRICING[model];
  const base = Object.keys(LLM_PRICING).sort((a, b) => b.length - a.length).find((k) => model.startsWith(k));
  return base ? LLM_PRICING[base] : UNKNOWN_MODEL_PRICING;
}

export function pricingKnown(model: string): boolean {
  return pricingFor(model) !== UNKNOWN_MODEL_PRICING;
}

/** Transcripción y embeddings (USD). Verificar con la tarifa vigente de OpenAI. */
export const TRANSCRIPTION_USD_PER_MIN: Record<string, number> = { "gpt-4o-mini-transcribe": 0.003, "gpt-4o-transcribe": 0.006, "whisper-1": 0.006 };
export const EMBEDDING_USD_PER_MTOK: Record<string, number> = { "text-embedding-3-small": 0.02, "text-embedding-3-large": 0.13 };

export function llmCostMicros(model: string, input: number, output: number, cached: number, extraPricing?: Record<string, { input: number; output: number; cacheRead: number }>): number {
  const p = extraPricing?.[model] ?? pricingFor(model);
  return Math.round(input * p.input + output * p.output + cached * p.cacheRead); // tokens * USD/Mtok = micro-USD
}

export async function recordUsage(
  u: {
    orgId: string;
    kind: "llm" | "transcription" | "embedding" | "whatsapp";
    provider: string;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    units?: number;
    costMicros: number;
    currency?: string;
    conversationId?: string | null;
    meta?: unknown;
    /** economy | standard | advanced | direct (respuesta sin IA) */
    tier?: string | null;
  },
  sql: DbLike = db(),
) {
  await sql`insert into usage_events(org_id, kind, provider, model, input_tokens, output_tokens, cached_tokens, units, cost_micros, currency, conversation_id, meta, tier)
    values (${u.orgId}, ${u.kind}, ${u.provider}, ${u.model ?? null}, ${u.inputTokens ?? 0}, ${u.outputTokens ?? 0}, ${u.cachedTokens ?? 0},
            ${u.units ?? 0}, ${u.costMicros}, ${u.currency ?? "USD"}, ${u.conversationId ?? null}, ${u.meta === undefined ? null : sql.json(u.meta as never)}, ${u.tier ?? null})`;
}

/** Gasto de IA de hoy (zona horaria de la empresa) en céntimos de USD. */
export async function dailyAiSpendCents(orgId: string, timezone: string, sql: DbLike = db()): Promise<number> {
  const [r] = await sql`select coalesce(sum(cost_micros), 0)::bigint as m from usage_events
    where org_id = ${orgId} and kind <> 'whatsapp' and created_at >= (date_trunc('day', now() at time zone ${timezone}) at time zone ${timezone})`;
  return Math.round(Number(r.m) / 10_000);
}

/** Gasto de IA del mes en céntimos de USD (para el límite de consumo). */
export async function monthlyAiSpendCents(orgId: string, sql: DbLike = db()): Promise<number> {
  const [r] = await sql`select coalesce(sum(cost_micros), 0)::bigint as m from usage_events
    where org_id = ${orgId} and kind <> 'whatsapp' and created_at >= date_trunc('month', now())`;
  return Math.round(Number(r.m) / 10_000);
}
