import { db, type DbLike } from "@/lib/db";
import { cleanText, isGreeting, isThanks } from "@/ai/routing";

/**
 * Respuestas que no necesitan IA: se leen de la base de datos o de textos
 * configurados por la tienda. Coste cero y sin riesgo de inventar datos.
 * Sólo en español y para mensajes cortos e inequívocos; ante la duda, responde la IA.
 */
export interface DirectInput {
  orgId: string;
  text: string;
  language: string | null;
  firstContact: boolean;
  lastOutboundText: string | null;
  orgName: string;
  assistantName: string;
  greetingMessage: string | null;
  storeHours: string | null;
  storeAddress: string | null;
}

const HOURS_Q = /^(?:y )?(?:cual es (?:el|vuestro) horario|que horario (?:teneis|tienen|hay)|horario(?: de la tienda)?|a que hora (?:abr|cerr)\w*(?: hoy| manana| el sabado| los sabados| el domingo)?|(?:abr\w+|est\w+ abiertos) (?:hoy|manana|el sabado|los sabados|el domingo))\s*\?*$/;
const ADDRESS_Q = /^(?:y )?(?:donde (?:estais|esta la tienda|teneis la tienda|os encuentro)|cual es (?:la|vuestra) direccion|direccion(?: de la tienda)?)\s*\?*$/;

export async function directAnswer(d: DirectInput, sql: DbLike = db()): Promise<{ body: string; kind: string } | null> {
  if (d.language && d.language !== "es") return null;
  const text = d.text.trim();
  if (!text || text.length > 160) return null;
  const t = cleanText(text).replace(/[!.]+$/, "");

  if (isGreeting(t)) {
    if (d.firstContact) {
      const custom = d.greetingMessage?.trim();
      // Un saludo personalizado debe dejar claro que responde un asistente automático
      const disclosed = custom && /virtual|autom[aá]tic|\bia\b|inteligencia artificial|\bbot\b|chatbot/i.test(custom);
      const body = custom
        ? disclosed ? custom : `${custom}\n\n(Te atiende ${d.assistantName}, el asistente virtual de ${d.orgName}.)`
        : `¡Hola! Soy ${d.assistantName}, el asistente virtual de ${d.orgName}. Cuéntame qué mueble buscas (tipo, medidas o estilo) y te ayudo a encontrarlo. Si prefieres hablar con una persona del equipo, dímelo cuando quieras.`;
      return { body, kind: "greeting" };
    }
    return { body: "¡Hola de nuevo! ¿En qué te puedo ayudar?", kind: "greeting" };
  }
  // Agradecimiento sólo si no hay una pregunta nuestra pendiente de respuesta
  if (isThanks(t) && !d.firstContact && !(d.lastOutboundText ?? "").trim().endsWith("?")) {
    return { body: "¡A ti! Aquí me tienes para lo que necesites 🙂", kind: "thanks" };
  }
  if (HOURS_Q.test(t) && d.storeHours) {
    return { body: `Nuestro horario es: ${d.storeHours}.${d.storeAddress ? ` Estamos en ${d.storeAddress}.` : ""}`, kind: "hours" };
  }
  if (ADDRESS_Q.test(t) && d.storeAddress) {
    return { body: `Estamos en ${d.storeAddress}.${d.storeHours ? ` Horario: ${d.storeHours}.` : ""}`, kind: "address" };
  }
  // Pregunta frecuente redactada por la tienda (coincidencia casi literal)
  if (t.length >= 8) {
    const [faq] = await sql`
      select content, similarity(public.f_unaccent(lower(question)), ${t}) as score from kb_documents
      where org_id = ${d.orgId} and kind = 'faq' and status = 'active' and authorized
        and question is not null and length(content) between 1 and 900
      order by similarity(public.f_unaccent(lower(question)), ${t}) desc limit 1`;
    if (faq && Number(faq.score) >= 0.72) return { body: String(faq.content).trim(), kind: "faq" };
  }
  return null;
}
