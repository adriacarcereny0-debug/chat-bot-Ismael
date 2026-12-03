/** Normaliza texto: minúsculas, sin tildes, espacios colapsados. */
export function normalize(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

export function slugify(s: string): string {
  return normalize(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * Divide una respuesta en mensajes naturales de WhatsApp: cada párrafo es un
 * mensaje (máx. 3); si hay más párrafos se agrupan hasta maxLen caracteres.
 * Nunca supera el límite de 4096 caracteres de la API.
 */
export function splitForWhatsApp(text: string, maxLen = 900, maxMessages = 3): string[] {
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  let out: string[];
  if (paragraphs.length <= maxMessages) out = paragraphs;
  else {
    out = [];
    let current = "";
    for (const p of paragraphs) {
      if (current && (current + "\n\n" + p).length > maxLen) {
        out.push(current);
        current = p;
      } else current = current ? `${current}\n\n${p}` : p;
    }
    if (current) out.push(current);
  }
  return out.flatMap((m) => {
    if (m.length <= 4000) return [m];
    const parts: string[] = [];
    for (let i = 0; i < m.length; i += 4000) parts.push(m.slice(i, i + 4000));
    return parts;
  });
}
