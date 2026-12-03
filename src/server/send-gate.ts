import { db, type DbLike } from "@/lib/db";

/**
 * Puerta final de envío. Se evalúa para CADA mensaje justo antes de llamar a Meta,
 * aunque el mensaje se generara antes (defensa en profundidad frente a carreras):
 *  - parada de emergencia (empresa o plataforma) → no sale nada automático;
 *  - intervención humana → se cancela lo automático creado antes de que una persona tomara el control;
 *  - baja del cliente → nada automático salvo respuesta a un mensaje nuevo del propio cliente;
 *  - modo prueba / simulador → se simula sin enviar a WhatsApp.
 */
export type GateDecision = { action: "send" } | { action: "cancel"; reason: string } | { action: "simulate"; reason: string };

export interface GateInput {
  sender: string;
  createdAt: Date;
  conv: { mode: string; manual_since: Date | null; ai_paused_until: Date | null; is_sandbox: boolean };
  customer: { wa_id: string; opted_out_at: Date | null };
  /** Fecha del último mensaje recibido del cliente (created_at). */
  lastInboundAt: Date | null;
  /** Fecha del último mensaje enviado por una persona (panel o móvil). */
  lastHumanOutAt: Date | null;
  org: { ai_enabled: boolean; test_mode: boolean; test_numbers: string[] };
  platformAiEnabled: boolean;
  now?: Date;
}

const AUTOMATED = new Set(["ai", "automation"]);

export function gateDecision(g: GateInput): GateDecision {
  const now = g.now ?? new Date();
  if (g.conv.is_sandbox) return { action: "simulate", reason: "Simulador del panel" };
  if (AUTOMATED.has(g.sender)) {
    if (!g.platformAiEnabled) return { action: "cancel", reason: "Parada de emergencia de la plataforma activa" };
    if (!g.org.ai_enabled) return { action: "cancel", reason: "Parada de emergencia activa: IA y envíos automáticos detenidos" };
    if (g.conv.mode === "manual" && (g.sender === "automation" || !g.conv.manual_since || g.createdAt < g.conv.manual_since)) {
      return { action: "cancel", reason: "Conversación atendida por una persona" };
    }
    if (g.conv.ai_paused_until && g.conv.ai_paused_until > now) return { action: "cancel", reason: "IA en pausa en esta conversación" };
    if (g.lastHumanOutAt && g.lastHumanOutAt > g.createdAt) return { action: "cancel", reason: "Un vendedor respondió después de generarse este mensaje" };
    if (g.customer.opted_out_at) {
      const answersNewMessage = g.sender === "ai" && !!g.lastInboundAt && g.lastInboundAt > g.customer.opted_out_at;
      if (!answersNewMessage) return { action: "cancel", reason: "El cliente se dio de baja" };
    }
  }
  if (g.org.test_mode && !g.org.test_numbers.includes(g.customer.wa_id)) {
    return { action: "simulate", reason: "Modo prueba: no se envía a clientes reales" };
  }
  return { action: "send" };
}

export async function platformAiEnabled(sql: DbLike = db()): Promise<boolean> {
  const [f] = await sql`select value from platform_flags where key = 'ai_enabled'`;
  return f ? f.value !== false : true;
}

/** Contexto de la puerta para una conversación (se relee en cada envío: el estado puede cambiar entre mensajes). */
export async function loadGateContext(conversationId: string, sql: DbLike = db()) {
  const [r] = await sql`
    select c.mode, c.manual_since, c.ai_paused_until, c.is_sandbox, cu.wa_id, cu.opted_out_at,
      o.ai_enabled, o.test_mode, o.test_numbers,
      (select max(created_at) from messages where conversation_id = c.id and direction = 'in') as last_in,
      (select max(created_at) from messages where conversation_id = c.id and direction = 'out' and sender in ('agent','phone_app') and status <> 'failed') as last_human
    from conversations c join customers cu on cu.id = c.customer_id join organizations o on o.id = c.org_id
    where c.id = ${conversationId}`;
  if (!r) return null;
  const platform = await platformAiEnabled(sql);
  return (sender: string, createdAt: Date) =>
    gateDecision({
      sender,
      createdAt: new Date(createdAt),
      conv: { mode: r.mode, manual_since: r.manual_since, ai_paused_until: r.ai_paused_until, is_sandbox: r.is_sandbox },
      customer: { wa_id: r.wa_id, opted_out_at: r.opted_out_at },
      lastInboundAt: r.last_in,
      lastHumanOutAt: r.last_human,
      org: { ai_enabled: r.ai_enabled, test_mode: r.test_mode, test_numbers: r.test_numbers ?? [] },
      platformAiEnabled: platform,
    });
}
