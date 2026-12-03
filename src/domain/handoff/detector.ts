import { normalize } from "@/lib/text";

/**
 * Detección determinista (previa a la IA) de situaciones que exigen un humano.
 * Funciona aunque el proveedor de IA esté caído. Multilingüe (es/ca/en/fr/pt/it/de).
 */
export type HandoffReason =
  | "human_request"
  | "complaint"
  | "return_request"
  | "payment_issue"
  | "angry_customer"
  | "missing_info"
  | "discount_exceeded"
  | "approval_required"
  | "ai_error"
  | "ai_disabled"
  | "budget_exceeded";

export const HANDOFF_LABELS: Record<HandoffReason, string> = {
  human_request: "El cliente pide hablar con una persona",
  complaint: "Reclamación",
  return_request: "Solicitud de devolución",
  payment_issue: "Incidencia de pago",
  angry_customer: "Cliente molesto",
  missing_info: "La IA no dispone de información suficiente",
  discount_exceeded: "Descuento superior al autorizado",
  approval_required: "Requiere aprobación humana",
  ai_error: "Error del motor de IA",
  ai_disabled: "IA detenida (parada de emergencia)",
  budget_exceeded: "Límite de gasto de IA alcanzado",
};

const PATTERNS: Record<Exclude<HandoffReason, "missing_info" | "discount_exceeded" | "approval_required" | "ai_error" | "angry_customer" | "ai_disabled" | "budget_exceeded">, RegExp[]> = {
  human_request: [
    /\b(hablar|habla|hablo|pasame|pasar|pasa|ponme|quiero|necesito|puedo hablar)\b.{0,25}\b(persona|humano|humana|agente|comercial|vendedor|vendedora|encargad[oa]|dependient[ea]|alguien real|responsable|operador[a]?)\b/,
    /\b(eres|es) (un )?(robot|bot|maquina|ia)\b.{0,30}\b(persona|humano)\b/,
    /\b(no quiero hablar con (un|una)? ?(bot|robot|maquina|ia))\b/,
    /\b(talk|speak|chat)\b.{0,20}\b(human|person|agent|someone|representative)\b/,
    /\b(parlar|parla)\b.{0,20}\b(persona|huma|agent)\b/,
    /\b(parler)\b.{0,20}\b(humain|personne|conseiller)\b/,
    /\b(falar)\b.{0,20}\b(pessoa|humano|atendente)\b/,
    /^\s*(humano|persona|agente|human|asesor)\s*[.!?]*\s*$/,
  ],
  complaint: [
    /\b(reclamacion|reclamar|queja|hoja de reclamaciones|denuncia|consumo|abogado|estafa|estafadores|timo)\b/,
    /\b(ha llegado|llego|vino|me llego)\b.{0,30}\b(roto|rota|danad[oa]|golpead[oa]|defectuos[oa]|mal estado|rajad[oa]|manchad[oa])\b/,
    /\b(roto|rota|defectuos[oa]|desperfecto|tara)\b/,
    /\b(complaint|broken|damaged|defective|scam)\b/,
  ],
  return_request: [/\b(devolver|devolucion|devoluciones|desistimiento|reembolso|reembolsar|cancelar (el|mi) pedido|anular (el|mi) pedido)\b/, /\b(return|refund|cancel my order)\b/, /\b(retornar|retorn)\b/],
  payment_issue: [
    /\b(me (han )?cobrado|cobro|cargo|cargado)\b.{0,30}\b(dos veces|doble|de mas|duplicad[oa]|sin|y no)\b/,
    /\b(no (me )?(funciona|deja|va)|error|fallo|rechazad[oa]|denegad[oa])\b.{0,30}\b(pago|pagar|tarjeta|enlace|link|bizum|transferencia)\b/,
    /\b(pago|tarjeta|enlace de pago)\b.{0,30}\b(error|fallo|rechazad[oa]|no funciona|denegad[oa])\b/,
    /\b(payment)\b.{0,20}\b(failed|error|declined|charged twice)\b/,
  ],
};

const INSULTS = /\b(idiota|imbecil|inutil(es)?|gilipollas|subnormal|cabron(es)?|mierda|joder|vergüenza|verguenza|ridicul[oa]s?|lamentable|incompetentes?|sinverguenzas?|ladrones|estafadores|fatal|pesimo|horrible|cutre)\b/;

/** Puntuación de enfado 0..1 combinando léxico, mayúsculas y exclamaciones. */
export function angerScore(raw: string): number {
  const t = normalize(raw);
  let score = 0;
  if (INSULTS.test(t)) score += 0.55;
  const letters = raw.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, "");
  if (letters.length >= 12 && letters.replace(/[^A-ZÁÉÍÓÚÑ]/g, "").length / letters.length > 0.7) score += 0.3;
  if (/[!¡]{3,}/.test(raw) || /\?{3,}/.test(raw)) score += 0.15;
  if (/\b(llevo|llevamos)\b.{0,20}\b(dias|semanas|horas|meses)\b.{0,30}\b(esperando|sin respuesta|sin noticias)\b/.test(t)) score += 0.35;
  if (/\b(nadie (me )?(contesta|responde)|no (me )?contestais|no me haceis caso)\b/.test(t)) score += 0.35;
  return Math.min(1, score);
}

export function detectHandoff(text: string): { reason: HandoffReason; confidence: number } | null {
  if (!text) return null;
  const t = normalize(text);
  for (const reason of ["human_request", "complaint", "return_request", "payment_issue"] as const) {
    if (PATTERNS[reason].some((re) => re.test(t))) return { reason, confidence: 0.9 };
  }
  const anger = angerScore(text);
  if (anger >= 0.5) return { reason: "angry_customer", confidence: anger };
  return null;
}

/** Palabras clave de baja de comunicaciones comerciales. */
export function detectOptOut(text: string): boolean {
  const t = normalize(text).replace(/[.!¡¿?]/g, "").trim();
  return /^(baja|stop|darme de baja|dar de baja|no quiero (recibir )?mas mensajes|unsubscribe|cancelar suscripcion|no me escribais mas|no me escribas mas)$/.test(t) ||
    /\b(no (me )?(envieis|mandeis|enviéis|escribais) mas (mensajes|publicidad|ofertas))\b/.test(t);
}

export function detectOptIn(text: string): boolean {
  const t = normalize(text).replace(/[.!¡¿?]/g, "").trim();
  return /^(alta|si quiero recibir ofertas|quiero recibir ofertas|start)$/.test(t);
}
