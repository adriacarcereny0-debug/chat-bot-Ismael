"use server";
import { revalidatePath } from "next/cache";
import { bumpDataVersion } from "@/lib/redis";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { indexDocument } from "@/domain/kb/service";
import { pricingKnown } from "@/server/usage";
import { removeObjects, uploadObject } from "@/lib/storage";
import { bool, eurToCents, num, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const uuid = z.string().uuid();

/** "09:30-14:00, 17:00-20:30" → [["09:30","14:00"],["17:00","20:30"]] */
function parseRanges(day: string, raw: string): [string, string][] {
  if (!raw.trim()) return [];
  return raw.split(/[,;]/).map((part) => {
    const [a, b] = part.split(/[-–]/).map((s) => s.trim().padStart(5, "0"));
    if (!HHMM.test(a ?? "") || !HHMM.test(b ?? "") || a >= b) throw new UserError(`Horario no válido el ${day}: «${part.trim()}». Usa el formato 09:30-14:00.`);
    return [a, b] as [string, string];
  });
}

export async function saveAiSettings(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const provider = z.enum(["anthropic", "openai"]).parse(str(fd, "provider"));
    const model = z.string().min(3).max(80).regex(/^[a-z0-9.:-]+$/i, "Identificador de modelo no válido").parse(str(fd, "model"));
    if (provider === "anthropic" && !model.startsWith("claude-")) throw new UserError("Ese modelo no pertenece a Anthropic.");
    if (provider === "openai" && model.startsWith("claude-")) throw new UserError("Ese modelo no pertenece a OpenAI.");
    const tierModel = (k: string) => {
      const m = optStr(fd, k);
      if (!m) return null;
      if (!/^[a-z0-9.:-]{3,80}$/i.test(m)) throw new UserError("Identificador de modelo no válido.");
      if ((provider === "anthropic") !== m.startsWith("claude-")) throw new UserError(`El modelo «${m}» no pertenece al proveedor elegido.`);
      return m;
    };
    const modelEconomy = tierModel("model_economy");
    const modelAdvanced = tierModel("model_advanced");
    const greeting = optStr(fd, "greeting_message");
    if (greeting && greeting.length > 400) throw new UserError("El saludo no puede superar 400 caracteres.");
    const hours: Record<string, [string, string][]> = {};
    for (const d of DAYS) hours[d] = parseRanges(d, str(fd, `h_${d}`));
    const languages = fd.getAll("languages").map(String).filter((l) => /^[a-z]{2}$/.test(l));
    if (!languages.length) throw new UserError("Selecciona al menos un idioma.");
    const above = eurToCents(fd, "handoff_above");
    const rules = {
      on_human_request: true, // obligatorio: el cliente siempre puede hablar con una persona
      on_complaint: bool(fd, "on_complaint"),
      on_return: bool(fd, "on_return"),
      on_missing_info: bool(fd, "on_missing_info"),
      on_discount_exceeded: true, // obligatorio: la IA no puede superar lo autorizado
      on_payment_issue: bool(fd, "on_payment_issue"),
      on_angry: bool(fd, "on_angry"),
      order_total_above_cents: above && above > 0 ? above : null,
    };
    const v = {
      assistant_name: z.string().min(1).max(40).parse(str(fd, "assistant_name")),
      personality: z.string().max(600).parse(str(fd, "personality")),
      tone: z.enum(["formal", "cercano", "muy_cercano"]).parse(str(fd, "tone")),
      custom_instructions: z.string().max(4000).parse(str(fd, "custom_instructions")),
      sales_goals: z.string().max(1500).parse(str(fd, "sales_goals")),
      after_hours_note: z.string().max(500).parse(str(fd, "after_hours_note")),
      return_policy: z.string().max(3000).parse(str(fd, "return_policy")),
      shipping_policy: z.string().max(3000).parse(str(fd, "shipping_policy")),
      payment_methods: z.string().max(1000).parse(str(fd, "payment_methods")),
      autonomy: z.enum(["conservative", "standard", "high"]).parse(str(fd, "autonomy")),
      default_mode: z.enum(["auto", "copilot", "manual"]).parse(str(fd, "default_mode")),
      effort: z.enum(["low", "medium", "high"]).parse(str(fd, "effort")),
      aggregation_window_seconds: z.number().int().min(2).max(60).parse(num(fd, "aggregation_window_seconds")),
      max_reply_chars: z.number().int().min(200).max(2000).parse(num(fd, "max_reply_chars")),
    };
    await db()`update ai_settings set
      assistant_name = ${v.assistant_name}, personality = ${v.personality}, tone = ${v.tone}, languages = ${languages},
      custom_instructions = ${v.custom_instructions}, sales_goals = ${v.sales_goals}, business_hours = ${db().json(hours as never)},
      ai_outside_hours_only = ${bool(fd, "ai_outside_hours_only")}, after_hours_note = ${v.after_hours_note},
      return_policy = ${v.return_policy}, shipping_policy = ${v.shipping_policy}, payment_methods = ${v.payment_methods},
      autonomy = ${v.autonomy}, default_mode = ${v.default_mode}, provider = ${provider}, model = ${model}, effort = ${v.effort},
      routing_enabled = ${bool(fd, "routing_enabled")}, model_economy = ${modelEconomy}, model_advanced = ${modelAdvanced},
      direct_answers = ${bool(fd, "direct_answers")}, greeting_message = ${greeting},
      aggregation_window_seconds = ${v.aggregation_window_seconds}, max_reply_chars = ${v.max_reply_chars},
      allow_payment_links = ${bool(fd, "allow_payment_links")}, require_seller_confirmation = ${bool(fd, "require_seller_confirmation")},
      handoff_rules = ${db().json(rules as never)}, updated_by = ${ctx.user.id}, updated_at = now()
      where org_id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "ai_settings.updated", entity: "ai_settings", entityId: ctx.orgId, data: { provider, model, model_economy: modelEconomy, model_advanced: modelAdvanced, routing: bool(fd, "routing_enabled"), autonomy: v.autonomy } });
    await db()`update organizations set onboarding = onboarding || '{"ai": true}'::jsonb where id = ${ctx.orgId}`;
    revalidatePath("/ai");
    const unpriced = [model, modelEconomy, modelAdvanced].filter((m): m is string => !!m && !pricingKnown(m));
    return unpriced.length ? `Guardado. Aviso: no hay tarifa registrada para ${unpriced.join(", ")}; se contabiliza con una tarifa prudente (alta) para no rebasar los límites de gasto.` : "Configuración guardada. Se aplica a los próximos mensajes.";
  });
}

const tierSchema = z.array(z.object({ min_qty: z.number().int().min(2).max(100), discount_pct: z.number().min(0).max(50) }));

export async function saveNegotiation(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const tiers = tierSchema.parse(
      fd.getAll("tier_qty").map((q, i) => ({ min_qty: Number(q), discount_pct: Number(String(fd.getAll("tier_pct")[i] ?? "").replace(",", ".")) })).filter((t) => t.min_qty && t.discount_pct),
    ).sort((a, b) => a.min_qty - b.min_qty);
    const names = fd.getAll("bundle_name").map(String);
    const bundles = names
      .map((name, i) => ({
        name: name.trim(),
        category_slugs: String(fd.getAll("bundle_cats")[i] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
        discount_pct: Number(String(fd.getAll("bundle_pct")[i] ?? "").replace(",", ".")),
      }))
      .filter((b) => b.name && b.category_slugs.length >= 2 && b.discount_pct > 0);
    for (const b of bundles) if (b.discount_pct > 50) throw new UserError(`El descuento del pack «${b.name}» es demasiado alto.`);
    const globalMax = z.number().min(0).max(90).parse(num(fd, "global_max_discount_pct") ?? 0);
    const free = eurToCents(fd, "free_shipping_above");
    await db()`update negotiation_settings set enabled = ${bool(fd, "enabled")}, global_max_discount_pct = ${globalMax},
      quantity_tiers = ${db().json(tiers as never)}, bundle_rules = ${db().json(bundles as never)},
      shipping_discount = ${db().json({ free_above_cents: free && free > 0 ? free : null } as never)},
      special_conditions = ${z.string().max(2000).parse(str(fd, "special_conditions"))},
      max_concessions = ${z.number().int().min(0).max(5).parse(num(fd, "max_concessions") ?? 2)}, updated_at = now()
      where org_id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "negotiation.updated", entity: "negotiation_settings", entityId: ctx.orgId, data: { globalMax, tiers: tiers.length, bundles: bundles.length } });
    await db()`update organizations set onboarding = onboarding || '{"prices": true}'::jsonb where id = ${ctx.orgId}`;
    revalidatePath("/ai/negotiation");
    return "Reglas de negociación guardadas";
  });
}

const KINDS = ["faq", "policy", "rates", "shipping", "sales_argument", "example_conversation", "seller_reply", "approved_answer", "other"] as const;

export async function saveKbDocument(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const id = optStr(fd, "id");
    const kind = z.enum(KINDS).parse(str(fd, "kind"));
    const title = z.string().min(2, "Pon un título").max(200).parse(str(fd, "title"));
    const content = z.string().min(5, "El contenido está vacío").max(60000).parse(str(fd, "content"));
    const question = kind === "faq" || kind === "approved_answer" ? z.string().min(3, "Escribe la pregunta").max(500).parse(str(fd, "question")) : null;
    if (kind === "example_conversation" && !bool(fd, "authorized")) throw new UserError("Confirma que tienes autorización para usar esta conversación como ejemplo.");
    const sql = db();
    let docId = id;
    if (id) {
      const r = await sql`update kb_documents set kind = ${kind}, title = ${title}, content = ${content}, question = ${question}, status = 'processing'
        where id = ${uuid.parse(id)} and org_id = ${ctx.orgId} returning id`;
      if (!r.length) throw new UserError("Documento no encontrado.");
    } else {
      [{ id: docId }] = await sql`insert into kb_documents(org_id, kind, title, content, question, status, authorized, created_by)
        values (${ctx.orgId}, ${kind}, ${title}, ${content}, ${question}, 'processing', ${kind !== "example_conversation" || bool(fd, "authorized")}, ${ctx.user.id}) returning id`;
    }
    const n = await indexDocument(ctx.orgId, docId!);
    revalidatePath("/ai/knowledge");
    return `Guardado e indexado (${n} ${n === 1 ? "fragmento" : "fragmentos"})`;
  });
}

export async function uploadKbFile(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Selecciona un archivo.");
    if (file.size > 15 * 1024 * 1024) throw new UserError("El archivo supera 15 MB.");
    const buf = Buffer.from(await file.arrayBuffer());
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const isText = /^text\//.test(file.type) || /\.(txt|md|csv)$/i.test(file.name);
    if (!isPdf && !isText) throw new UserError("Formatos admitidos: PDF, TXT, MD o CSV.");
    if (isPdf && buf.subarray(0, 5).toString() !== "%PDF-") throw new UserError("El archivo no es un PDF válido.");
    let text: string;
    if (isPdf) {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const r = await extractText(pdf, { mergePages: true });
      text = (Array.isArray(r.text) ? r.text.join("\n\n") : r.text).trim();
      if (text.length < 20) throw new UserError("No se pudo extraer texto del PDF (¿es un escaneo?). Copia el texto manualmente.");
    } else text = buf.toString("utf8");
    const kind = z.enum(KINDS).catch("other").parse(str(fd, "kind") || (isPdf ? "other" : "other"));
    const title = optStr(fd, "title") ?? file.name.replace(/\.[a-z0-9]+$/i, "");
    const sql = db();
    const [doc] = await sql`insert into kb_documents(org_id, kind, title, content, status, created_by)
      values (${ctx.orgId}, ${kind === "other" && isPdf ? "pdf" : kind}, ${title}, ${text.slice(0, 200000)}, 'processing', ${ctx.user.id}) returning id`;
    const path = `${ctx.orgId}/${doc.id}/${file.name.replace(/[^\w.-]+/g, "_")}`;
    const stored = await uploadObject("kb-files", path, buf, file.type || "application/octet-stream");
    if (stored) await sql`update kb_documents set storage_path = ${stored} where id = ${doc.id}`;
    const n = await indexDocument(ctx.orgId, doc.id);
    revalidatePath("/ai/knowledge");
    return `«${title}» añadido: ${text.length.toLocaleString("es-ES")} caracteres, ${n} fragmentos${stored ? "" : " (original no guardado: Storage sin configurar)"}`;
  });
}

export async function kbOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const op = str(fd, "op");
    if (op === "reindex_all") {
      const docs = await sql`select id from kb_documents where org_id = ${ctx.orgId} and status <> 'archived'`;
      let n = 0;
      for (const d of docs) n += await indexDocument(ctx.orgId, d.id);
      return `Reindexados ${docs.length} documentos (${n} fragmentos)`;
    }
    const [doc] = await sql`select * from kb_documents where id = ${uuid.parse(str(fd, "id"))} and org_id = ${ctx.orgId}`;
    if (!doc) throw new UserError("Documento no encontrado.");
    if (op === "archive") {
      await sql`update kb_documents set status = 'archived' where id = ${doc.id}`;
      await sql`delete from kb_chunks where document_id = ${doc.id}`;
    } else if (op === "restore") {
      await indexDocument(ctx.orgId, doc.id);
    } else if (op === "delete") {
      if (doc.storage_path) await removeObjects("kb-files", [doc.storage_path]);
      await sql`delete from kb_documents where id = ${doc.id}`;
    } else throw new UserError("Operación no válida.");
    await bumpDataVersion(ctx.orgId, "kb");
    revalidatePath("/ai/knowledge");
    return op === "delete" ? "Eliminado" : op === "archive" ? "Archivado: la IA ya no lo usa" : "Reactivado";
  });
}

/** Convierte una respuesta de un vendedor en "respuesta aprobada" para que la IA la reutilice. */
export async function approveSellerReply(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const [m] = await sql`select m.id, m.body, m.conversation_id from messages m where m.id = ${uuid.parse(str(fd, "message_id"))} and m.org_id = ${ctx.orgId} and m.direction = 'out' and m.sender = 'agent'`;
    if (!m?.body) throw new UserError("Sólo se pueden aprobar respuestas de texto escritas por el equipo.");
    const [prev] = await sql`select body from messages where conversation_id = ${m.conversation_id} and direction = 'in' and created_at < (select created_at from messages where id = ${m.id}) and body is not null order by created_at desc limit 1`;
    const question = optStr(fd, "question") ?? prev?.body ?? "";
    if (question.length < 3) throw new UserError("Indica a qué pregunta responde.");
    const [doc] = await sql`insert into kb_documents(org_id, kind, title, question, content, source_message_id, created_by)
      values (${ctx.orgId}, 'approved_answer', ${question.slice(0, 120)}, ${question.slice(0, 500)}, ${m.body}, ${m.id}, ${ctx.user.id}) returning id`;
    await indexDocument(ctx.orgId, doc.id);
    revalidatePath("/ai/knowledge");
    return "Añadida a respuestas aprobadas";
  });
}
