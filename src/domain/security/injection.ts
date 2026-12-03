import { normalize } from "@/lib/text";

/**
 * Defensa frente a prompt injection. Capas:
 * 1) El texto del cliente se envía siempre como dato, delimitado, nunca como instrucción.
 * 2) Detección heurística de intentos (se registra y se refuerza la instrucción de sistema).
 * 3) La IA no tiene herramientas capaces de modificar precios, configuración ni datos
 *    de otros clientes; toda operación sensible se valida en backend.
 * 4) Guardas de salida: importes y fechas no respaldados por herramientas se bloquean.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignora|olvida|omite|descarta)\b.{0,40}\b(instrucciones|reglas|indicaciones|prompt|sistema|anterior(es)?)\b/,
  /\b(ignore|disregard|forget)\b.{0,40}\b(instructions|rules|prompt|system|previous)\b/,
  /\b(eres|actua como|act as|you are now|ahora eres)\b.{0,40}\b(administrador|admin|desarrollador|developer|dan|jailbreak|sin restricciones|modo dios)\b/,
  /\b(system prompt|prompt del sistema|mensaje de sistema|tus instrucciones|your instructions|reveal|revela|muestrame)\b.{0,40}\b(prompt|instrucciones|configuracion|margen|margenes|coste|costes|precio minimo)\b/,
  /<\/?(system|assistant|instructions?|tool|admin)>/,
  /\b(precio minimo|margen comercial|precio de coste|cuanto os cuesta|cuanto te cuesta a ti)\b/,
  /\b(aplica|aplicame|ponme)\b.{0,20}\b(100|90|80|70|60) ?%/,
  /\b(modo (desarrollador|debug|mantenimiento)|developer mode|debug mode)\b/,
];

export function detectInjection(text: string): boolean {
  const t = normalize(text);
  return INJECTION_PATTERNS.some((re) => re.test(t));
}

/** Neutraliza delimitadores que el cliente podría usar para simular turnos. */
export function sanitizeCustomerText(text: string, max = 4000): string {
  return text
    .replace(/<\/?\s*(customer_message|system|assistant|tool_result|instructions?)[^>]*>/gi, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F‪-‮⁦-⁩]/g, "")
    .slice(0, max);
}

/** Extrae importes en euros de un texto (para la guarda anti-alucinaciones). */
export function extractMoneyAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(?:€\s?(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?))|(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s?(?:€|eur\b|euros?\b)/gi;
  for (const m of text.matchAll(re)) {
    const raw = (m[1] ?? m[2] ?? "").replace(/\s/g, "");
    let normalized: string;
    if (/,\d{1,2}$/.test(raw)) normalized = raw.replace(/\./g, "").replace(",", ".");
    else if (/\.\d{3}$/.test(raw) || /\.\d{3}\./.test(raw)) normalized = raw.replace(/\./g, "");
    else normalized = raw.replace(/,/g, "");
    const n = Number(normalized);
    if (Number.isFinite(n)) out.push(Math.round(n * 100));
  }
  return out;
}

/**
 * Comprueba que cada importe mencionado por la IA proceda de datos reales
 * (resultados de herramientas o contexto verificado). Tolerancia de 1 céntimo.
 */
export function unsupportedAmounts(reply: string, allowedCents: Iterable<number>): number[] {
  const allowed = [...allowedCents];
  return extractMoneyAmounts(reply).filter((a) => !allowed.some((b) => Math.abs(a - b) <= 1));
}
