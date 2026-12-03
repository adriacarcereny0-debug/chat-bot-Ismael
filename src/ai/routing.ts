import { normalize } from "@/lib/text";

/**
 * Selección de modelo por turno, con reglas deterministas (no cuesta tokens):
 *  - economy:  saludos, agradecimientos, preguntas frecuentes, estado de pedido, horarios.
 *  - standard: recomendaciones, dudas de producto, transporte… (la conversación normal).
 *  - advanced: negociación, carritos grandes, sospecha de manipulación, reintentos tras una
 *              respuesta con datos no verificados y mensajes largos con muchas preguntas.
 * Ante la duda se sube de nivel: la calidad comercial manda sobre el ahorro.
 */
export type Tier = "economy" | "standard" | "advanced";

export interface RouteInput {
  text: string;
  hasImage: boolean;
  hasAudio: boolean;
  stage: string | null;
  cartItems: number;
  negotiationInProgress: boolean;
  injectionSuspected: boolean;
  firstContact: boolean;
  /** El cliente tiene presupuestos o pedidos abiertos en esta conversación. */
  openDeal: boolean;
}

const GREETING = /^(hola+|buenas( tardes| noches| dias)?|buenos dias|hey|hello|hi|bon dia|bona tarda|ola|bonjour|ciao|que tal|saludos)[\s!.,¡?¿]*$/;
const THANKS = /^(muchas |mil )?gracias( por todo| por la info(rmacion)?)?[\s!.,👍🙏😊🙂]*$|^(ok|vale|perfecto|genial|estupendo|de acuerdo)[,.! ]*(muchas )?gracias[\s!.👍🙏😊🙂]*$/;
const FAQ_HINTS = /\b(horario|hora(s)? (abr|cerr)|abr(en|is)|cerr(ais|an)|donde (estais|esta la tienda|teneis la tienda)|direccion de la tienda|como llego|formas? de pago|metodos? de pago|aceptais (tarjeta|bizum|transferencia)|financia|garantia|devolucion(es)?|devolver|telefono de (la tienda|contacto))\b/;
const ORDER_STATUS = /\b(mi pedido|estado del pedido|cuando (llega|me llega)|seguimiento|numero de pedido|ped-\d+)\b/;
const NEGOTIATION = /\b(descuento|rebaja|rebajar|me lo dejas|me lo dejais|dejamelo|precio final|ultimo precio|mejor precio|negociar|oferta|si me lo (dejas|dejais)|mas barato|me hac(es|eis) (precio|algo)|regat)/;
const COMPLEX = /\b(comparar|diferencia entre|cual es mejor|varios|presupuesto (para|de) (todo|la casa|el piso)|amueblar)\b/;

export function cleanText(text: string): string {
  return normalize(text).replace(/^[¡¿\s]+/, "").trim();
}

export const isGreeting = (text: string) => GREETING.test(cleanText(text));
export const isThanks = (text: string) => THANKS.test(cleanText(text));
export const isFaqLike = (text: string) => FAQ_HINTS.test(cleanText(text));

export function chooseTier(r: RouteInput): { tier: Tier; reason: string } {
  const t = cleanText(r.text);
  const questions = (r.text.match(/\?/g) ?? []).length;

  if (r.injectionSuspected) return { tier: "advanced", reason: "posible manipulación" };
  if (NEGOTIATION.test(t) || r.negotiationInProgress || r.stage === "negotiating") return { tier: "advanced", reason: "negociación" };
  if (r.cartItems >= 3) return { tier: "advanced", reason: "pedido con varios productos" };
  if (t.length > 700 || questions >= 4 || COMPLEX.test(t)) return { tier: "advanced", reason: "consulta compleja" };

  if (r.hasImage) return { tier: "standard", reason: "imagen del cliente" };
  if (r.openDeal) return { tier: "standard", reason: "venta en curso" };

  const short = t.length <= 120 && questions <= 1;
  if (short && (GREETING.test(t) || THANKS.test(t))) return { tier: "economy", reason: "saludo o agradecimiento" };
  if (short && (FAQ_HINTS.test(t) || ORDER_STATUS.test(t))) return { tier: "economy", reason: "pregunta frecuente" };
  return { tier: "standard", reason: "conversación comercial" };
}

export const DEFAULT_MODELS: Record<"anthropic" | "openai", Record<Tier, string>> = {
  anthropic: { economy: "claude-haiku-5-5", standard: "claude-sonnet-5-5", advanced: "claude-opus-5-5" },
  openai: { economy: "gpt-5-nano", standard: "gpt-5-mini", advanced: "gpt-5-mini" },
};

export const TIER_EFFORT: Record<Tier, "low" | "medium" | "high"> = { economy: "low", standard: "low", advanced: "medium" };

/** Historial que necesita cada nivel (menos mensajes = menos tokens). */
export const TIER_HISTORY: Record<Tier, number> = { economy: 6, standard: 14, advanced: 20 };

function belongs(provider: "anthropic" | "openai", model: string | null | undefined): model is string {
  if (!model) return false;
  return provider === "anthropic" ? model.startsWith("claude-") : !model.startsWith("claude-");
}

export function modelFor(
  settings: { provider: "anthropic" | "openai"; model: string; model_economy?: string | null; model_advanced?: string | null; routing_enabled?: boolean; effort: "low" | "medium" | "high" },
  tier: Tier,
): { model: string; effort: "low" | "medium" | "high" } {
  const d = DEFAULT_MODELS[settings.provider];
  const standard = belongs(settings.provider, settings.model) ? settings.model : d.standard;
  if (settings.routing_enabled === false) return { model: standard, effort: settings.effort };
  if (tier === "economy") return { model: belongs(settings.provider, settings.model_economy) ? settings.model_economy : d.economy, effort: "low" };
  if (tier === "advanced") {
    // El esfuerzo del nivel avanzado nunca baja del configurado por la empresa
    const effort = settings.effort === "high" ? "high" : TIER_EFFORT.advanced;
    return { model: belongs(settings.provider, settings.model_advanced) ? settings.model_advanced : d.advanced, effort };
  }
  return { model: standard, effort: settings.effort === "high" ? "medium" : settings.effort };
}

export function nextTier(t: Tier): Tier | null {
  return t === "economy" ? "standard" : t === "standard" ? "advanced" : null;
}
