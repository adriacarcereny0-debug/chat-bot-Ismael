import { z } from "zod";
import { db } from "@/lib/db";
import { formatMoney } from "@/lib/money";
import { normalize } from "@/lib/text";
import { mergeFilters, parseProductQuery } from "@/domain/catalog/query";
import { findAlternatives, findComplements, getPublicProduct, searchProducts, type PublicProduct } from "@/domain/catalog/search";
import { negotiate } from "@/domain/negotiation/engine";
import { buildQuote, createOrderFromQuote, persistQuote, ORDER_STATUS_LABEL, type DeliveryInput } from "@/domain/sales/orders";
import { loadNegotiationSettings, offerMatches, priceLines, toNegotiationItems, type StoredOffer } from "@/domain/sales/pricing";
import { availableSlots } from "@/domain/logistics/service";
import { searchKnowledge } from "@/domain/kb/service";
import { createPaymentLink } from "@/payments/stripe";
import { salesEnabled } from "@/lib/env";
import type { HandoffReason } from "@/domain/handoff/detector";
import type { ToolDef } from "./providers/types";
import type { AiSettingsRow, OrgRow } from "./prompt";

export interface SalesState {
  shown?: { id: string; name: string; price: number }[];
  offer?: StoredOffer & { concessions: number };
  concessions?: number;
  quote?: { id: string; number: string; total: number };
  order?: { id: string; number: string };
  signals?: Record<string, boolean>;
  lastPostalCode?: string;
}

export interface ToolContext {
  orgId: string;
  conversationId: string;
  customerId: string;
  mode: "auto" | "copilot";
  settings: AiSettingsRow;
  org: OrgRow;
  state: SalesState;
  /** Medios a enviar tras la respuesta (fotos reales de catálogo). */
  media: { productId: string; mediaIds: string[] }[];
  handoff: { reason: HandoffReason; summary: string; priority: "high" | "urgent" } | null;
  customerPatch: Record<string, unknown>;
  /** Importes (céntimos) y textos de fecha verificados en este turno, para las guardas de salida. */
  verifiedAmounts: Set<number>;
  verifiedText: string[];
  latestCustomerText: string;
}

const eur = (n: number | null | undefined) => (n == null ? null : Math.round(n * 100));

function trackProduct(ctx: ToolContext, p: PublicProduct) {
  ctx.verifiedAmounts.add(p.priceCents);
  ctx.verifiedAmounts.add(p.listPriceCents);
  if (p.shippingCostCents) ctx.verifiedAmounts.add(p.shippingCostCents);
  if (p.assemblyCostCents) ctx.verifiedAmounts.add(p.assemblyCostCents);
  for (const v of p.variants) {
    ctx.verifiedAmounts.add(v.priceCents);
    ctx.verifiedAmounts.add(v.listPriceCents);
  }
  const shown = ctx.state.shown ?? [];
  if (!shown.some((s) => s.id === p.id)) shown.push({ id: p.id, name: p.name, price: p.priceCents });
  ctx.state.shown = shown.slice(-12);
}

function productSummary(p: PublicProduct, currency: string) {
  return {
    id: p.id,
    nombre: p.name,
    referencia: p.reference,
    categoria: p.category,
    precio: formatMoney(p.priceCents, currency),
    precio_sin_oferta: p.onSale ? formatMoney(p.listPriceCents, currency) : undefined,
    oferta_hasta: p.onSale ? p.saleEndsAt : undefined,
    disponibilidad: { in_stock: "en stock", low_stock: "pocas unidades", backorder: "bajo pedido", out_of_stock: "agotado" }[p.availability],
    medidas: p.dimensionsText ?? ([p.widthCm, p.lengthCm, p.heightCm].some(Boolean) ? `${p.widthCm ?? "?"} x ${p.lengthCm ?? "?"} x ${p.heightCm ?? "?"} cm (ancho x largo/fondo x alto)` : null),
    colores: p.colors,
    materiales: p.materials,
    plazo_entrega_dias: p.deliveryDaysMin || p.deliveryDaysMax ? `${p.deliveryDaysMin ?? "?"}-${p.deliveryDaysMax ?? "?"}` : null,
    montaje: p.assemblyAvailable ? (p.assemblyCostCents != null ? formatMoney(p.assemblyCostCents, currency) : "disponible (coste según zona)") : "no disponible",
    garantia_meses: p.warrantyMonths,
    fotos: p.mediaCount,
    variantes: p.variants.length
      ? p.variants.map((v) => ({ id: v.id, nombre: v.name, color: v.color, medidas: v.widthCm ? `${v.widthCm}x${v.lengthCm ?? "?"}` : undefined, precio: formatMoney(v.priceCents, currency), stock: v.stock > 0 ? "sí" : "no" }))
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// Esquemas de entrada (validados en backend antes de ejecutar)
// ---------------------------------------------------------------------------
const itemSchema = z.object({ product_id: z.string().min(1), variant_id: z.string().nullish(), quantity: z.number().int().min(1).max(50).default(1) });
const deliverySchema = z.object({
  postal_code: z.string().nullish(),
  delivery_type: z.enum(["street", "upstairs", "pickup"]).default("street"),
  floor: z.number().int().min(0).max(40).nullish(),
  has_elevator: z.boolean().nullish(),
  assembly: z.boolean().default(false),
});

const schemas = {
  search_products: z.object({
    query: z.string().default(""),
    category: z.enum(["sofas", "canapes", "colchones", "camas", "armarios", "mesas", "sillas", "salon"]).nullish(),
    max_price_eur: z.number().positive().nullish(),
    min_price_eur: z.number().nonnegative().nullish(),
    width_cm: z.number().positive().nullish(),
    length_cm: z.number().positive().nullish(),
    color: z.string().nullish(),
    material: z.string().nullish(),
    in_stock_only: z.boolean().nullish(),
    on_sale_only: z.boolean().nullish(),
  }),
  get_product_details: z.object({ product_id: z.string().min(1) }),
  send_product_media: z.object({ product_id: z.string().min(1), variant_id: z.string().nullish(), max_items: z.number().int().min(1).max(4).default(2) }),
  find_alternatives: z.object({ product_id: z.string().min(1), kind: z.enum(["alternatives", "complements"]).default("alternatives") }),
  calculate_shipping: z.object({ items: z.array(itemSchema).min(1).max(10) }).merge(deliverySchema),
  check_delivery_availability: z.object({ postal_code: z.string().min(4) }),
  negotiate_price: z.object({ items: z.array(itemSchema).min(1).max(10), requested_total_eur: z.number().positive().nullish(), requested_discount_pct: z.number().min(0).max(100).nullish() }),
  create_quote: z.object({ items: z.array(itemSchema).min(1).max(10) }).merge(deliverySchema),
  create_order: z.object({
    quote_number: z.string().min(3),
    customer_name: z.string().min(2),
    address_line: z.string().min(4),
    city: z.string().min(2),
    postal_code: z.string().min(4),
    province: z.string().nullish(),
    floor: z.string().nullish(),
    has_elevator: z.boolean().nullish(),
    email: z.string().email().nullish(),
    delivery_slot_id: z.string().uuid().nullish(),
    notes: z.string().max(500).nullish(),
  }),
  get_order_status: z.object({ order_number: z.string().nullish() }),
  search_knowledge: z.object({ query: z.string().min(2) }),
  update_customer_profile: z.object({
    name: z.string().max(80).nullish(),
    language: z.string().max(10).nullish(),
    email: z.string().email().nullish(),
    budget_min_eur: z.number().nonnegative().nullish(),
    budget_max_eur: z.number().positive().nullish(),
    interested_product_ids: z.array(z.string()).max(5).nullish(),
    not_interested: z.boolean().nullish(),
  }),
  create_stock_alert: z.object({ product_id: z.string().min(1), variant_id: z.string().nullish() }),
  request_human: z.object({
    reason: z.enum(["human_request", "complaint", "return_request", "payment_issue", "angry_customer", "missing_info", "discount_exceeded", "approval_required"]),
    summary: z.string().min(5).max(600),
  }),
} as const;

type ToolName = keyof typeof schemas;

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const itemsJson = {
  type: "array",
  items: obj({ product_id: { type: "string" }, variant_id: { type: "string", description: "id de variante si el producto tiene variantes" }, quantity: { type: "integer", minimum: 1 } }, ["product_id", "quantity"]),
};
const deliveryJson = {
  postal_code: { type: "string" },
  delivery_type: { type: "string", enum: ["street", "upstairs", "pickup"], description: "street=a pie de calle, upstairs=subida a domicilio, pickup=recogida en tienda" },
  floor: { type: "integer", description: "planta (0=bajo)" },
  has_elevator: { type: "boolean" },
  assembly: { type: "boolean", description: "si quiere montaje" },
};

export const TOOL_DEFS: Record<ToolName, ToolDef> = {
  search_products: {
    name: "search_products",
    description: "Busca en el catálogo real productos que cumplan TODAS las condiciones. Devuelve precio vigente, stock, medidas y variantes que encajan. Usa medidas en cm y precios en euros con IVA.",
    inputSchema: obj({
      query: { type: "string", description: "texto libre del cliente (estilo, nombre, características)" },
      category: { type: "string", enum: ["sofas", "canapes", "colchones", "camas", "armarios", "mesas", "sillas", "salon"] },
      max_price_eur: { type: "number" },
      min_price_eur: { type: "number" },
      width_cm: { type: "number", description: "ancho (p.ej. 150 en un canapé de 150x190)" },
      length_cm: { type: "number", description: "largo (p.ej. 190)" },
      color: { type: "string" },
      material: { type: "string" },
      in_stock_only: { type: "boolean" },
      on_sale_only: { type: "boolean" },
    }),
  },
  get_product_details: { name: "get_product_details", description: "Ficha completa y actualizada de un producto (por id o referencia).", inputSchema: obj({ product_id: { type: "string" } }, ["product_id"]) },
  send_product_media: {
    name: "send_product_media",
    description: "Envía al cliente fotografías/vídeos reales del producto (se envían tras tu mensaje, con nombre y precio en el pie). Úsalo cuando ayude a decidir.",
    inputSchema: obj({ product_id: { type: "string" }, variant_id: { type: "string" }, max_items: { type: "integer", minimum: 1, maximum: 4 } }, ["product_id"]),
  },
  find_alternatives: {
    name: "find_alternatives",
    description: "Alternativas disponibles a un producto (agotado o fuera de presupuesto) o productos complementarios.",
    inputSchema: obj({ product_id: { type: "string" }, kind: { type: "string", enum: ["alternatives", "complements"] } }, ["product_id"]),
  },
  calculate_shipping: {
    name: "calculate_shipping",
    description: "Calcula cobertura y coste real de transporte, subida a domicilio y montaje para un código postal. Si devuelve needs_elevator_info o needs_floor, pregúntalo al cliente.",
    inputSchema: obj({ items: itemsJson, ...deliveryJson }, ["items", "delivery_type"]),
  },
  check_delivery_availability: {
    name: "check_delivery_availability",
    description: "Franjas de entrega con disponibilidad verificada para un código postal. Única fuente válida de fechas de entrega.",
    inputSchema: obj({ postal_code: { type: "string" } }, ["postal_code"]),
  },
  negotiate_price: {
    name: "negotiate_price",
    description: "Obligatorio cuando el cliente pide descuento o mejor precio. Devuelve la oferta autorizada (accept/counter/final_offer/escalate/no_negotiation). Comunica exactamente el total devuelto.",
    inputSchema: obj({ items: itemsJson, requested_total_eur: { type: "number", description: "total que propone el cliente, si lo dice" }, requested_discount_pct: { type: "number" } }, ["items"]),
  },
  create_quote: {
    name: "create_quote",
    description: "Genera y registra un presupuesto con precios, descuentos autorizados, transporte y montaje reales. Necesita CP salvo recogida en tienda.",
    inputSchema: obj({ items: itemsJson, ...deliveryJson }, ["items", "delivery_type"]),
  },
  create_order: {
    name: "create_order",
    description: "Registra el pedido a partir de un presupuesto aceptado y devuelve enlace de pago seguro o indica que el equipo lo confirmará. Requiere confirmación explícita del cliente.",
    inputSchema: obj(
      {
        quote_number: { type: "string" },
        customer_name: { type: "string" },
        address_line: { type: "string", description: "calle, número, piso/puerta" },
        city: { type: "string" },
        postal_code: { type: "string" },
        province: { type: "string" },
        floor: { type: "string" },
        has_elevator: { type: "boolean" },
        email: { type: "string" },
        delivery_slot_id: { type: "string", description: "id de franja devuelto por check_delivery_availability" },
        notes: { type: "string" },
      },
      ["quote_number", "customer_name", "address_line", "city", "postal_code"],
    ),
  },
  get_order_status: { name: "get_order_status", description: "Estado de los pedidos de ESTE cliente.", inputSchema: obj({ order_number: { type: "string" } }) },
  search_knowledge: {
    name: "search_knowledge",
    description: "Busca en la base de conocimiento de la tienda (políticas, garantías, financiación, preguntas frecuentes, argumentos, respuestas aprobadas).",
    inputSchema: obj({ query: { type: "string" } }, ["query"]),
  },
  update_customer_profile: {
    name: "update_customer_profile",
    description: "Guarda datos que el cliente ha dado: nombre, idioma, email, presupuesto aproximado, productos de interés, o que no está interesado.",
    inputSchema: obj({
      name: { type: "string" },
      language: { type: "string", description: "código ISO, p.ej. es, ca, en, fr" },
      email: { type: "string" },
      budget_min_eur: { type: "number" },
      budget_max_eur: { type: "number" },
      interested_product_ids: { type: "array", items: { type: "string" } },
      not_interested: { type: "boolean" },
    }),
  },
  create_stock_alert: { name: "create_stock_alert", description: "Avisa al cliente cuando un producto agotado vuelva a estar disponible.", inputSchema: obj({ product_id: { type: "string" }, variant_id: { type: "string" } }, ["product_id"]) },
  request_human: {
    name: "request_human",
    description: "Transfiere la conversación a un vendedor y le notifica con prioridad.",
    inputSchema: obj(
      {
        reason: { type: "string", enum: ["human_request", "complaint", "return_request", "payment_issue", "angry_customer", "missing_info", "discount_exceeded", "approval_required"] },
        summary: { type: "string", description: "resumen para el vendedor: qué quiere el cliente y qué falta" },
      },
      ["reason", "summary"],
    ),
  },
};

/** Herramientas de venta: sólo con SALES_FEATURES=true. Sin ellas, el asistente informa y pasa a una persona. */
export const SALES_TOOLS: ReadonlySet<string> = new Set(["calculate_shipping", "check_delivery_availability", "negotiate_price", "create_quote", "create_order", "get_order_status"]);

export function toolsForMode(mode: "auto" | "copilot", sales = salesEnabled()): ToolDef[] {
  return Object.values(TOOL_DEFS).filter((t) => (mode === "auto" || t.name !== "create_order") && (sales || !SALES_TOOLS.has(t.name)));
}

function json(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val === undefined ? undefined : val));
}

async function resolveProductId(ctx: ToolContext, idOrRef: string): Promise<string | null> {
  const p = await getPublicProduct(ctx.orgId, idOrRef);
  if (p) return p.id;
  // nombre aproximado entre los ya mostrados
  const n = normalize(idOrRef);
  return ctx.state.shown?.find((s) => normalize(s.name).includes(n))?.id ?? null;
}

const toItems = (items: z.infer<typeof itemSchema>[]) => items.map((i) => ({ productId: i.product_id, variantId: i.variant_id ?? null, quantity: i.quantity }));
const toDelivery = (d: z.infer<typeof deliverySchema>): DeliveryInput => ({ postalCode: d.postal_code ?? null, deliveryType: d.delivery_type, floor: d.floor ?? null, hasElevator: d.has_elevator ?? null, assembly: d.assembly });

/** Ejecuta una herramienta con validación estricta. Nunca lanza: devuelve error legible. */
export async function executeTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<{ content: string; isError: boolean }> {
  if (!(name in schemas)) return { content: `Herramienta desconocida: ${name}`, isError: true };
  if (!salesEnabled() && SALES_TOOLS.has(name)) return { content: "Esta tienda no gestiona ventas por el chat: pasa la consulta al equipo con request_human.", isError: true };
  if (ctx.mode === "copilot" && name === "create_order") return { content: "En modo copiloto el pedido lo registra el vendedor.", isError: true };
  const parsed = schemas[name as ToolName].safeParse(rawInput ?? {});
  if (!parsed.success) return { content: `Parámetros no válidos: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, isError: true };
  try {
    const out = await run(name as ToolName, parsed.data as never, ctx);
    return { content: typeof out === "string" ? out : json(out), isError: false };
  } catch (e) {
    return { content: `Error interno al ejecutar ${name}: ${(e as Error).message}`, isError: true };
  }
}

async function run(name: ToolName, input: any, ctx: ToolContext): Promise<unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const cur = ctx.org.currency;
  const sql = db();
  switch (name) {
    case "search_products": {
      const i = input as z.infer<typeof schemas.search_products>;
      const parsed = parseProductQuery(`${i.query} ${ctx.latestCustomerText}`);
      const filters = mergeFilters(
        {
          text: null,
          category: i.category ?? null,
          maxPriceCents: eur(i.max_price_eur),
          minPriceCents: eur(i.min_price_eur),
          widthCm: i.width_cm ?? null,
          lengthCm: i.length_cm ?? null,
          color: i.color ?? null,
          material: i.material ?? null,
          inStockOnly: i.in_stock_only ?? undefined,
          onSaleOnly: i.on_sale_only ?? undefined,
        },
        { ...parsed, color: i.color === undefined ? null : parsed.color, material: i.material === undefined ? null : parsed.material },
      );
      // Con categoría o medidas, el texto libre sólo se usa si aporta algo distinto
      const residual = normalize(i.query).replace(/\d+|x|cm|euros?|€|menos|de|por|un|una|el|la|con|para|hasta/g, " ").trim();
      if (residual.length > 3 && !filters.category) filters.text = i.query;
      let results = await searchProducts(ctx.orgId, { ...filters, limit: 5 });
      let relaxed: string | null = null;
      if (!results.length && filters.color) {
        results = await searchProducts(ctx.orgId, { ...filters, color: null, limit: 5 });
        if (results.length) relaxed = "sin el filtro de color";
      }
      results.forEach((p) => trackProduct(ctx, p));
      ctx.state.signals = { ...(ctx.state.signals ?? {}), productsViewed: true };
      return {
        filtros_aplicados: {
          categoria: filters.category,
          medidas: filters.widthCm ? `${filters.widthCm}x${filters.lengthCm ?? "?"}` : undefined,
          precio_max: filters.maxPriceCents ? formatMoney(filters.maxPriceCents, cur) : undefined,
          color: filters.color,
          material: filters.material,
        },
        total: results.length,
        nota: results.length ? (relaxed ? `No hay resultados exactos; se muestran resultados ${relaxed}.` : undefined) : "No hay productos que cumplan todas las condiciones. Ofrece ajustar algún criterio (medida, presupuesto) o pregunta si quiere alternativas. No inventes productos.",
        productos: results.map((p) => productSummary(p, cur)),
      };
    }
    case "get_product_details": {
      const p = await getPublicProduct(ctx.orgId, input.product_id);
      if (!p) return { error: "Producto no encontrado" };
      trackProduct(ctx, p);
      return { ...productSummary(p, cur), descripcion: p.description };
    }
    case "send_product_media": {
      const pid = await resolveProductId(ctx, input.product_id);
      if (!pid) return { error: "Producto no encontrado" };
      const rows = await sql`select id from product_media where org_id = ${ctx.orgId} and product_id = ${pid}
        and (${input.variant_id ?? null}::uuid is null or variant_id is null or variant_id = ${input.variant_id ?? null}::uuid)
        order by (variant_id is not null) desc, sort limit ${input.max_items}`;
      if (!rows.length) return { enviado: 0, nota: "Este producto no tiene fotos cargadas. No prometas fotos; ofrece describirlo o consultarlo con el equipo." };
      if (ctx.media.some((m) => m.productId === pid)) return { enviado: 0, nota: "Ya se van a enviar fotos de este producto." };
      ctx.media.push({ productId: pid, mediaIds: rows.map((r) => r.id) });
      return { enviado: rows.length, nota: "Las fotos se enviarán justo después de tu mensaje, con nombre y precio en el pie. No repitas el precio de cada foto." };
    }
    case "find_alternatives": {
      const pid = await resolveProductId(ctx, input.product_id);
      if (!pid) return { error: "Producto no encontrado" };
      const list = input.kind === "complements" ? await findComplements(ctx.orgId, pid) : await findAlternatives(ctx.orgId, pid);
      list.forEach((p) => trackProduct(ctx, p));
      return { total: list.length, productos: list.map((p) => productSummary(p, cur)), nota: list.length ? undefined : "No hay alternativas configuradas o disponibles." };
    }
    case "calculate_shipping":
    case "create_quote": {
      const i = input as z.infer<typeof schemas.create_quote>;
      const delivery = toDelivery(i);
      if (delivery.postalCode) ctx.state.lastPostalCode = delivery.postalCode;
      ctx.state.signals = { ...(ctx.state.signals ?? {}), askedShipping: true, providedPostalCode: !!delivery.postalCode };
      const offer = ctx.state.offer ?? null;
      const built = await buildQuote(ctx.orgId, toItems(i.items), delivery, offer);
      if (!built.ok) return { ok: false, motivo: built.needs ?? "error", detalle: built.errors.join("; ") };
      const q = built.quote;
      [q.subtotalCents, q.discountCents, q.shippingCents, q.assemblyCents, q.totalCents, q.subtotalCents - q.discountCents, q.shipping.shippingCents, q.shipping.upstairsCents].forEach((a) => ctx.verifiedAmounts.add(a));
      q.lines.forEach((l) => [l.unitCents, l.totalCents, l.listUnitCents].forEach((a) => ctx.verifiedAmounts.add(a)));
      const summary = {
        zona: q.shipping.ok ? q.shipping.zoneName : null,
        productos: q.lines.map((l) => ({ nombre: l.name, cantidad: l.quantity, precio_unidad: formatMoney(l.unitCents, cur), total: formatMoney(l.totalCents, cur) })),
        subtotal: formatMoney(q.subtotalCents, cur),
        descuento: q.discountCents ? formatMoney(q.discountCents, cur) : undefined,
        motivos_descuento: q.automaticReasons.length ? q.automaticReasons : undefined,
        transporte: q.shipping.ok ? formatMoney(q.shipping.shippingCents, cur) : null,
        subida_domicilio: q.shipping.ok && q.shipping.upstairsCents ? formatMoney(q.shipping.upstairsCents, cur) : undefined,
        montaje: q.assemblyCents ? formatMoney(q.assemblyCents, cur) : undefined,
        total: formatMoney(q.totalCents, cur),
        plazo_orientativo_dias: q.shipping.ok ? `${q.shipping.leadDaysMin}-${q.shipping.leadDaysMax}` : null,
        notas: q.shipping.ok ? q.shipping.notes : [],
      };
      if (name === "calculate_shipping") return summary;
      const handoffAbove = Number((ctx.settings.handoff_rules as { order_total_above_cents?: number | null }).order_total_above_cents ?? 0);
      const needsApproval = handoffAbove > 0 && q.totalCents > handoffAbove;
      const saved = await persistQuote(ctx.orgId, {
        customerId: ctx.customerId,
        conversationId: ctx.conversationId,
        quote: q,
        delivery,
        byAi: true,
        status: ctx.mode === "copilot" ? "draft" : needsApproval ? "pending_approval" : "sent",
      });
      ctx.state.quote = { id: saved.id, number: saved.number, total: q.totalCents };
      ctx.state.signals = { ...(ctx.state.signals ?? {}), quoteSent: true };
      if (needsApproval) {
        ctx.handoff = { reason: "approval_required", summary: `Presupuesto ${saved.number} de ${formatMoney(q.totalCents, cur)} supera el importe que requiere aprobación.`, priority: "high" };
        return { ...summary, numero_presupuesto: saved.number, estado: "pendiente de aprobación por el responsable", nota: "Informa de que un compañero revisa el presupuesto y le confirma enseguida." };
      }
      return { ...summary, numero_presupuesto: saved.number, valido_dias: 7 };
    }
    case "check_delivery_availability": {
      const { zone, slots } = await availableSlots(ctx.orgId, input.postal_code);
      if (!zone) return { cobertura: false, nota: "Sin cobertura configurada para ese CP. Ofrece consultarlo con el equipo." };
      const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
      const out = slots.map((s) => ({ id: s.id, fecha: fmt(s.date), fecha_iso: s.date, franja: `${s.start}-${s.end}` }));
      out.forEach((s) => ctx.verifiedText.push(s.fecha, s.fecha_iso, s.franja));
      return {
        cobertura: true,
        zona: zone.name,
        plazo_orientativo_dias: `${zone.lead_days_min}-${zone.lead_days_max}`,
        franjas_disponibles: out,
        nota: out.length ? "Sólo puedes ofrecer estas franjas." : "No hay franjas publicadas todavía: da el plazo orientativo, sin fecha concreta, e indica que el equipo confirmará el día.",
      };
    }
    case "negotiate_price": {
      const i = input as z.infer<typeof schemas.negotiate_price>;
      const { lines, errors } = await priceLines(ctx.orgId, toItems(i.items));
      if (errors.length) return { error: errors.join("; ") };
      const settings = await loadNegotiationSettings(ctx.orgId);
      // Un precio autorizado por una persona no se renegocia: es el definitivo
      const approved = ctx.state.offer?.approvedBy && offerMatches(ctx.state.offer, lines) ? ctx.state.offer : null;
      if (approved) {
        ctx.verifiedAmounts.add(approved.totalCents);
        return { decision: "final_offer", total_ofertado: formatMoney(approved.totalCents, cur), instruccion: "Precio especial autorizado por el responsable. Es el precio final; no hay más descuento.", validez: approved.expiresAt };
      }
      const prevOffer = ctx.state.offer && lines.every((l) => ctx.state.offer!.items.some((o) => o.key === l.key && o.quantity === l.quantity)) ? ctx.state.offer : null;
      const result = negotiate({
        items: toNegotiationItems(lines),
        settings,
        concessionsSoFar: prevOffer?.concessions ?? 0,
        previousOfferTotalCents: prevOffer?.totalCents ?? null,
        requestedTotalCents: eur(i.requested_total_eur),
        requestedDiscountPct: i.requested_discount_pct ?? null,
      });
      ctx.state.signals = { ...(ctx.state.signals ?? {}), requestedDiscount: true };
      const unitPrices = Object.fromEntries(result.perItem.map((p) => [p.key, p.unitOfferCents]));
      ctx.state.offer = {
        items: lines.map((l) => ({ key: l.key, quantity: l.quantity })),
        unitPrices,
        totalCents: result.offerTotalCents,
        expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
        concessions: result.concessionsUsed,
      };
      [result.offerTotalCents, result.listTotalCents, result.listTotalCents - result.offerTotalCents].forEach((a) => ctx.verifiedAmounts.add(a));
      result.perItem.forEach((p) => ctx.verifiedAmounts.add(p.unitOfferCents));
      if (result.decision === "escalate") {
        const [conv] = await sql`select customer_id from conversations where id = ${ctx.conversationId}`;
        await sql`insert into discount_requests(org_id, conversation_id, customer_id, product_id, quantity, list_price_cents, requested_price_cents, requested_pct)
          values (${ctx.orgId}, ${ctx.conversationId}, ${conv.customer_id}, ${lines[0].product.id}, ${lines.reduce((a, l) => a + l.quantity, 0)}, ${result.listTotalCents},
                  ${eur(i.requested_total_eur)}, ${i.requested_discount_pct ?? null})`;
        if ((ctx.settings.handoff_rules as { on_discount_exceeded?: boolean }).on_discount_exceeded !== false) {
          ctx.handoff = {
            reason: "discount_exceeded",
            summary: `Pide ${i.requested_total_eur ? formatMoney(eur(i.requested_total_eur)!, cur) : `${i.requested_discount_pct}%`} por ${lines.map((l) => `${l.quantity}× ${l.product.name}`).join(", ")} (PVP ${formatMoney(result.listTotalCents, cur)}). Oferta máxima automática: ${formatMoney(result.offerTotalCents, cur)}.`,
            priority: "high",
          };
        }
      }
      const explain: Record<string, string> = {
        no_negotiation: "La negociación está desactivada: sólo aplican los descuentos automáticos indicados. Explica amablemente que el precio ya es el mejor disponible.",
        accept: "Puedes aceptar: comunica el total ofertado.",
        counter: "Contraoferta: comunica este total como un esfuerzo especial, sin revelar que hay más margen.",
        final_offer: "Es el mejor precio posible: comunícalo como precio final.",
        escalate: "Lo pedido excede lo autorizado. Ofrece el total indicado y explica que consultas la petición con el responsable (ya se le ha avisado).",
      };
      return {
        decision: result.decision,
        precio_lista: formatMoney(result.listTotalCents, cur),
        total_ofertado: formatMoney(result.offerTotalCents, cur),
        ahorro: result.listTotalCents > result.offerTotalCents ? formatMoney(result.listTotalCents - result.offerTotalCents, cur) : undefined,
        descuentos_automaticos: result.automaticReasons.length ? result.automaticReasons : undefined,
        validez: "72 horas",
        instruccion: explain[result.decision],
      };
    }
    case "create_order": {
      const i = input as z.infer<typeof schemas.create_order>;
      const [quote] = await sql`select id, customer_id, postal_code from quotes where org_id = ${ctx.orgId} and number = ${i.quote_number.trim().toUpperCase()}`;
      if (!quote || quote.customer_id !== ctx.customerId) return { error: "Presupuesto no encontrado para este cliente" };
      const [sandbox] = await sql`select 1 from conversations where id = ${ctx.conversationId} and is_sandbox`;
      if (sandbox) {
        // Simulador: se valida todo pero no se registra el pedido, no se toca el stock ni se cobra
        const [q] = await sql`select total_cents from quotes where id = ${quote.id}`;
        ctx.verifiedAmounts.add(q.total_cents);
        ctx.state.order = { id: "simulado", number: "PRUEBA" };
        return { pedido: "PRUEBA (simulado)", total: formatMoney(q.total_cents, cur), nota: "Simulador del panel: el pedido NO se registra, no se descuenta stock ni se genera enlace de pago. Con un cliente real aquí se crearía el pedido." };
      }
      if (i.email) await sql`update customers set email = ${i.email} where id = ${ctx.customerId} and org_id = ${ctx.orgId}`;
      const requireConfirmation = ctx.settings.require_seller_confirmation || !ctx.settings.allow_payment_links;
      const res = await createOrderFromQuote(ctx.orgId, quote.id, {
        address: { recipientName: i.customer_name, line1: i.address_line, city: i.city, postalCode: i.postal_code, province: i.province ?? null, floor: i.floor ?? null, hasElevator: i.has_elevator ?? null, notes: i.notes ?? null },
        slotId: i.delivery_slot_id ?? null,
        requireConfirmation,
        byAi: true,
      });
      if (!res.ok) return { error: res.error };
      ctx.state.order = { id: res.orderId, number: res.number };
      ctx.verifiedAmounts.add(res.totalCents);
      ctx.customerPatch.name = ctx.customerPatch.name ?? i.customer_name;
      let paymentUrl: string | null = null;
      if (!requireConfirmation) {
        try {
          paymentUrl = (await createPaymentLink(ctx.orgId, res.orderId))?.url ?? null;
        } catch (e) {
          ctx.handoff = { reason: "payment_issue", summary: `No se pudo generar el enlace de pago del pedido ${res.number}: ${(e as Error).message}`, priority: "urgent" };
        }
      }
      if (!paymentUrl && !requireConfirmation && !ctx.handoff) {
        ctx.handoff = { reason: "approval_required", summary: `Pedido ${res.number} registrado sin pasarela de pago configurada: enviar instrucciones de pago.`, priority: "high" };
      }
      if (requireConfirmation) {
        ctx.handoff = { reason: "approval_required", summary: `Pedido ${res.number} (${formatMoney(res.totalCents, cur)}) pendiente de confirmación del vendedor.`, priority: "high" };
      }
      if (paymentUrl) ctx.verifiedText.push(paymentUrl);
      return {
        pedido: res.number,
        total: formatMoney(res.totalCents, cur),
        estado: ORDER_STATUS_LABEL[res.status],
        enlace_pago: paymentUrl ?? undefined,
        franja_reservada: res.slotBooked,
        precio_actualizado: res.priceChanged ? "El precio de algún producto ha cambiado desde el presupuesto; se aplica el más favorable para el cliente." : undefined,
        nota: paymentUrl
          ? "Envía el enlace de pago tal cual. El pago es seguro (Stripe). Al pagarse, el pedido se confirma automáticamente."
          : "Un compañero confirmará el pedido y le indicará cómo pagar. No inventes métodos de pago.",
      };
    }
    case "get_order_status": {
      const rows = await sql`select number, status, payment_status, total_cents, to_char(delivery_date, 'YYYY-MM-DD') as delivery_date, tracking_note, created_at
        from orders where org_id = ${ctx.orgId} and customer_id = ${ctx.customerId}
        and (${input.order_number ?? null}::text is null or number = ${(input.order_number ?? "").toUpperCase()})
        order by created_at desc limit 3`;
      rows.forEach((r) => {
        ctx.verifiedAmounts.add(r.total_cents);
        if (r.delivery_date) ctx.verifiedText.push(r.delivery_date);
      });
      return rows.length
        ? rows.map((r) => ({ pedido: r.number, estado: ORDER_STATUS_LABEL[r.status], pago: r.payment_status, total: formatMoney(r.total_cents, cur), entrega: r.delivery_date ?? "pendiente de programar", seguimiento: r.tracking_note ?? undefined }))
        : { nota: "Este cliente no tiene pedidos registrados." };
    }
    case "search_knowledge": {
      const hits = await searchKnowledge(ctx.orgId, input.query);
      hits.forEach((h) => ctx.verifiedText.push(h.content));
      // Importes que aparecen en documentos de la tienda también son datos verificados
      for (const h of hits) for (const m of h.content.matchAll(/(\d+(?:[.,]\d{1,2})?)\s?(?:€|euros?)/gi)) ctx.verifiedAmounts.add(Math.round(Number(m[1].replace(",", ".")) * 100));
      return hits.length ? hits.map((h) => ({ titulo: h.title, tipo: h.kind, contenido: h.content })) : { nota: "No hay información sobre esto en la base de conocimiento. No lo inventes." };
    }
    case "update_customer_profile": {
      const i = input as z.infer<typeof schemas.update_customer_profile>;
      if (i.name) ctx.customerPatch.name = i.name;
      if (i.language) ctx.customerPatch.language = i.language.toLowerCase().slice(0, 5);
      if (i.email) ctx.customerPatch.email = i.email;
      if (i.budget_min_eur != null) ctx.customerPatch.budget_min_cents = eur(i.budget_min_eur);
      if (i.budget_max_eur != null) ctx.customerPatch.budget_max_cents = eur(i.budget_max_eur);
      if (i.not_interested) ctx.state.signals = { ...(ctx.state.signals ?? {}), notInterested: true };
      if (i.interested_product_ids?.length) ctx.customerPatch.interest_ids = i.interested_product_ids;
      return { ok: true };
    }
    case "create_stock_alert": {
      const pid = await resolveProductId(ctx, input.product_id);
      if (!pid) return { error: "Producto no encontrado" };
      await sql`insert into stock_alerts(org_id, customer_id, product_id, variant_id) values (${ctx.orgId}, ${ctx.customerId}, ${pid}, ${input.variant_id ?? null})
        on conflict (customer_id, product_id, variant_id) do nothing`;
      return { ok: true, nota: "Le avisaremos por WhatsApp cuando vuelva a estar disponible (si acepta recibir el aviso)." };
    }
    case "request_human": {
      const urgent = ["complaint", "payment_issue", "angry_customer"].includes(input.reason);
      ctx.handoff = { reason: input.reason, summary: input.summary, priority: urgent ? "urgent" : "high" };
      return { ok: true, nota: "Vendedor avisado. Despídete brevemente indicando que un compañero continúa la conversación." };
    }
  }
}
