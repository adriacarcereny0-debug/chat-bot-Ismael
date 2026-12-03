import { normalize } from "@/lib/text";

/**
 * Extracción determinista de restricciones de una consulta en lenguaje natural.
 * La IA ya envía filtros estructurados a la herramienta de búsqueda; este parser
 * los complementa (y valida) para que "canape 150x190 menos de 300€" funcione
 * incluso con faltas de ortografía o si el modelo omite algún campo.
 */
export interface ProductFilters {
  text?: string | null;
  category?: string | null;
  maxPriceCents?: number | null;
  minPriceCents?: number | null;
  widthCm?: number | null;
  lengthCm?: number | null;
  color?: string | null;
  material?: string | null;
  inStockOnly?: boolean;
  onSaleOnly?: boolean;
  limit?: number;
}

const CATEGORY_HINTS: [RegExp, string][] = [
  [/\bcanap[eé]s?\b|\bcanapes?\b|\bcanape\b|\bkanape\b/, "canapes"],
  [/\bcolch[oó]n(es)?\b|\bcolchon(es)?\b|\bcolxo/, "colchones"],
  [/\bsof[aá]s?\b|\bsillon(es)?\b|\bchaise ?longue\b|\brinconera\b|\bsofa\b/, "sofas"],
  [/\bcamas?\b|\bcabecero\b|\bsomier\b|\blitera\b/, "camas"],
  [/\barmario(s)?\b|\bropero\b|\barmari\b/, "armarios"],
  [/\bmesas?\b/, "mesas"],
  [/\bsillas?\b|\btaburete/, "sillas"],
  [/\bmueble (de )?(tv|salon|television)\b|\baparador\b|\bvitrina\b|\bestanteria\b/, "salon"],
];

const COLORS = ["blanco", "negro", "gris", "beige", "marron", "azul", "verde", "rojo", "roble", "nogal", "natural", "crema", "antracita", "camel", "mostaza", "rosa", "cerezo", "wengue", "cambrian", "arena", "taupe"];
const MATERIALS = ["madera", "pino", "roble", "haya", "melamina", "aglomerado", "mdf", "metal", "hierro", "cristal", "vidrio", "marmol", "piel", "polipiel", "terciopelo", "tela", "lino", "chenilla", "viscoelastica", "viscoelastico", "muelles", "latex", "espuma", "rattan", "mimbre"];

/** Medidas de cama estándar ("de 135" => 135x190). */
const STD_LENGTH: Record<number, number> = { 80: 190, 90: 190, 105: 190, 120: 190, 135: 190, 140: 190, 150: 190, 160: 200, 180: 200, 200: 200 };

export function parseProductQuery(raw: string): ProductFilters {
  const t = normalize(raw).replace(/€/g, " € ");
  const f: ProductFilters = {};

  for (const [re, slug] of CATEGORY_HINTS) {
    if (re.test(t)) {
      f.category = slug;
      break;
    }
  }

  // Medidas "150x190", "150 × 190", "150 por 190", "150*190 cm"
  const dim = t.match(/(\d{2,3}(?:[.,]\d)?)\s*(?:x|×|\*|por)\s*(\d{2,3}(?:[.,]\d)?)/);
  if (dim) {
    f.widthCm = Number(dim[1].replace(",", "."));
    f.lengthCm = Number(dim[2].replace(",", "."));
  } else if (f.category && ["canapes", "colchones", "camas"].includes(f.category)) {
    const single = t.match(/\b(?:de|del|para|cama de|medida)\s*(80|90|105|120|135|140|150|160|180|200)\b/);
    if (single) {
      f.widthCm = Number(single[1]);
      f.lengthCm = STD_LENGTH[f.widthCm] ?? null;
    }
  }

  // Precio máximo: "menos de 300", "por debajo de 300€", "hasta 300 euros", "max 300", "<300", "no más de 300"
  const max = t.match(/(?:menos de|por debajo de|hasta|maximo|max\.?|no mas de|inferior a|<|que no pase de|presupuesto de|tengo)\s*(\d{2,5}(?:[.,]\d{1,2})?)\s*(?:€|eur|euros|e\b)?/);
  if (max) f.maxPriceCents = Math.round(Number(max[1].replace(",", ".")) * 100);
  const min = t.match(/(?:mas de|desde|minimo|a partir de|>)\s*(\d{2,5}(?:[.,]\d{1,2})?)\s*(?:€|eur|euros)/);
  if (min) f.minPriceCents = Math.round(Number(min[1].replace(",", ".")) * 100);
  const between = t.match(/entre\s*(\d{2,5})\s*y\s*(\d{2,5})\s*(?:€|eur|euros)?/);
  if (between) {
    f.minPriceCents = Number(between[1]) * 100;
    f.maxPriceCents = Number(between[2]) * 100;
  }

  f.color = COLORS.find((c) => new RegExp(`\\b${c}[oa]?s?\\b`).test(t)) ?? null;
  f.material = MATERIALS.find((m) => new RegExp(`\\b${m}s?\\b`).test(t)) ?? null;
  if (/\b(oferta|rebajad|descuento|promocion|outlet)\b/.test(t)) f.onSaleOnly = true;
  if (/\b(en stock|disponible ya|entrega inmediata|para ya)\b/.test(t)) f.inStockOnly = true;
  return f;
}

/** Combina filtros del modelo con los extraídos del texto del cliente (el modelo manda). */
export function mergeFilters(model: ProductFilters, parsed: ProductFilters): ProductFilters {
  const out: ProductFilters = { ...parsed };
  for (const [k, v] of Object.entries(model) as [keyof ProductFilters, unknown][]) {
    if (v !== undefined && v !== null && v !== "") (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
