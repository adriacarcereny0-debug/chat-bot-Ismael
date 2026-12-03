"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { uploadObject } from "@/lib/storage";
import { queueAndSend } from "@/server/messaging";
import { audit } from "@/server/audit";
import { enqueueConversation } from "@/queue/queues";
import { isWindowOpen } from "@/whatsapp/window";
import { STAGES } from "@/domain/crm/classifier";
import { runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();

async function loadConv(orgId: string, id: string) {
  const [c] = await db()`select * from conversations where id = ${uuid.parse(id)} and org_id = ${orgId}`;
  if (!c) throw new UserError("Conversación no encontrada.");
  return c;
}

const MAX_FILE = 16 * 1024 * 1024;

/** Mensaje del vendedor: se envía por la API y la IA deja de responder en esta conversación. */
export async function sendAgentMessage(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const conv = await loadConv(ctx.orgId, str(fd, "conversation_id"));
    const text = str(fd, "body").slice(0, 4096);
    const file = fd.get("file");
    const hasFile = file instanceof File && file.size > 0;
    if (!text && !hasFile) throw new UserError("Escribe un mensaje o adjunta un archivo.");
    if (!isWindowOpen(conv.last_inbound_at)) throw new UserError("Han pasado más de 24 h desde el último mensaje del cliente: WhatsApp sólo permite enviar una plantilla aprobada.");
    const sql = db();
    const messages: Parameters<typeof queueAndSend>[0] = [];
    if (hasFile) {
      if (file.size > MAX_FILE) throw new UserError("El archivo supera 16 MB.");
      const mime = file.type || "application/octet-stream";
      const type = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "document";
      const safe = file.name.replace(/[^\w.\-]+/g, "_").slice(-80);
      const path = `${ctx.orgId}/${conv.id}/out-${Date.now()}-${safe}`;
      const stored = await uploadObject("chat-media", path, Buffer.from(await file.arrayBuffer()), mime);
      if (!stored) throw new UserError("El almacenamiento de archivos no está configurado (Supabase Storage).");
      messages.push({ orgId: ctx.orgId, conversationId: conv.id, sender: "agent", authorId: ctx.user.id, type, body: text || null, media: { bucket: "chat-media", storage_path: stored, mime_type: mime, filename: file.name } });
    } else {
      messages.push({ orgId: ctx.orgId, conversationId: conv.id, sender: "agent", authorId: ctx.user.id, body: text });
    }
    await sql.begin(async (tx) => {
      // La intervención humana detiene al bot: pasa a manual (salvo copiloto, que sigue sugiriendo)
      await tx`update conversations set mode = case when mode = 'auto' then 'manual' else mode end, unread_count = 0,
        assigned_to = coalesce(assigned_to, ${ctx.user.id}), status = 'open' where id = ${conv.id}`;
      await tx`update ai_drafts set status = 'superseded' where conversation_id = ${conv.id} and status = 'pending'`;
    });
    await queueAndSend(messages);
    revalidatePath(`/inbox/${conv.id}`);
    return "Enviado";
  });
}

export async function sendTemplateMessage(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const conv = await loadConv(ctx.orgId, str(fd, "conversation_id"));
    const [tpl] = await db()`select * from message_templates where org_id = ${ctx.orgId} and id = ${uuid.parse(str(fd, "template_id"))}`;
    if (!tpl) throw new UserError("Plantilla no encontrada.");
    if (tpl.status !== "APPROVED") throw new UserError("Sólo se pueden enviar plantillas aprobadas por Meta.");
    const [cust] = await db()`select opted_out_at from customers where id = ${conv.customer_id}`;
    if (cust.opted_out_at && tpl.category === "MARKETING") throw new UserError("El cliente se ha dado de baja de comunicaciones comerciales.");
    const params = fd.getAll("param").map((p) => String(p).trim());
    if (params.some((p) => !p)) throw new UserError("Completa todas las variables de la plantilla.");
    await db()`update conversations set mode = case when mode = 'auto' then 'manual' else mode end where id = ${conv.id}`;
    await queueAndSend([
      {
        orgId: ctx.orgId,
        conversationId: conv.id,
        sender: "agent",
        authorId: ctx.user.id,
        type: "template",
        body: renderTemplateBody(tpl.components, params),
        template: { name: tpl.name, language: tpl.language, components: params.length ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] : undefined },
      },
    ]);
    revalidatePath(`/inbox/${conv.id}`);
    return "Plantilla enviada";
  });
}

function renderTemplateBody(components: { type: string; text?: string }[], params: string[]): string {
  const body = components.find((c) => c.type === "BODY")?.text ?? "";
  return body.replace(/\{\{(\d+)\}\}/g, (_, i) => params[Number(i) - 1] ?? "");
}

export async function setConversationMode(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const conv = await loadConv(ctx.orgId, str(fd, "conversation_id"));
    const mode = z.enum(["auto", "copilot", "manual"]).parse(str(fd, "mode"));
    const sql = db();
    if (mode === "manual") {
      await sql`update conversations set mode = 'manual', assigned_to = coalesce(assigned_to, ${ctx.user.id}) where id = ${conv.id}`;
    } else {
      await sql`update conversations set mode = ${mode}, handoff_reason = null, priority = 'normal', ai_paused_until = null where id = ${conv.id}`;
      // Si quedan mensajes del cliente sin responder, la IA los retoma
      const [p] = await sql`select count(*)::int n from messages where conversation_id = ${conv.id} and direction = 'in' and processed_at is null`;
      if (p.n > 0) await enqueueConversation(conv.id, 0, { force: true });
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "conversation.mode", entity: "conversation", entityId: conv.id, data: { from: conv.mode, to: mode } });
    revalidatePath(`/inbox/${conv.id}`);
    return { auto: "La IA responde de forma automática", copilot: "La IA sugiere y tú apruebas", manual: "Atención manual: la IA no responderá" }[mode];
  });
}

/** Devuelve a la IA los mensajes del cliente recibidos en modo manual que nadie ha respondido. */
export async function retryWithAi(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const conv = await loadConv(ctx.orgId, str(fd, "conversation_id"));
    const sql = db();
    const [last] = await sql`select created_at from messages where conversation_id = ${conv.id} and direction = 'out' and status <> 'failed' order by created_at desc limit 1`;
    await sql`update messages set processed_at = null where conversation_id = ${conv.id} and direction = 'in'
      and created_at > ${last?.created_at ?? new Date(0)}`;
    await sql`update conversations set mode = 'auto', handoff_reason = null, priority = 'normal', ai_paused_until = null where id = ${conv.id}`;
    await enqueueConversation(conv.id, 0, { force: true });
    revalidatePath(`/inbox/${conv.id}`);
    return "La IA responderá a los mensajes pendientes";
  });
}

export async function decideDraft(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const sql = db();
    const [d] = await sql`select d.*, c.last_inbound_at from ai_drafts d join conversations c on c.id = d.conversation_id
      where d.id = ${uuid.parse(str(fd, "draft_id"))} and d.org_id = ${ctx.orgId} and d.status = 'pending'`;
    if (!d) throw new UserError("El borrador ya no está disponible.");
    if (str(fd, "decision") === "discard") {
      await sql`update ai_drafts set status = 'discarded', decided_by = ${ctx.user.id}, decided_at = now() where id = ${d.id}`;
      revalidatePath(`/inbox/${d.conversation_id}`);
      return "Borrador descartado";
    }
    const body = str(fd, "body").slice(0, 4096);
    if (!body) throw new UserError("El mensaje está vacío.");
    if (!isWindowOpen(d.last_inbound_at)) throw new UserError("La ventana de 24 h está cerrada: usa una plantilla.");
    const edited = body !== d.body;
    const updated = await sql`update ai_drafts set status = 'sent', decided_by = ${ctx.user.id}, decided_at = now() where id = ${d.id} and status = 'pending' returning id`;
    if (!updated.length) throw new UserError("Otro usuario ya decidió sobre este borrador.");
    const msgs: Parameters<typeof queueAndSend>[0] = [
      { orgId: ctx.orgId, conversationId: d.conversation_id, sender: edited ? "agent" : "ai", authorId: ctx.user.id, body, idempotencyKey: `draft:${d.id}`, aiMeta: { draft_id: d.id, approved_by: ctx.user.id, edited } },
    ];
    for (const a of d.attachments as { productId: string; mediaIds: string[] }[]) {
      for (const mediaId of a.mediaIds ?? []) {
        const [pm] = await sql`select kind from product_media where id = ${mediaId} and org_id = ${ctx.orgId}`;
        if (pm) msgs.push({ orgId: ctx.orgId, conversationId: d.conversation_id, sender: "ai", type: pm.kind === "video" ? "video" : pm.kind === "document" ? "document" : "image", media: { product_media_id: mediaId }, idempotencyKey: `draft:${d.id}:${mediaId}` });
      }
    }
    await queueAndSend(msgs);
    revalidatePath(`/inbox/${d.conversation_id}`);
    return "Enviado";
  });
}

export async function updateConversation(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const conv = await loadConv(ctx.orgId, str(fd, "conversation_id"));
    const op = str(fd, "op");
    const sql = db();
    switch (op) {
      case "close":
        await sql`update conversations set status = 'closed', handoff_reason = null, priority = 'normal', unread_count = 0 where id = ${conv.id}`;
        break;
      case "reopen":
        await sql`update conversations set status = 'open' where id = ${conv.id}`;
        break;
      case "assign": {
        const to = str(fd, "user_id");
        if (to) {
          const [m] = await sql`select 1 from memberships where org_id = ${ctx.orgId} and user_id = ${uuid.parse(to)} and active`;
          if (!m) throw new UserError("Usuario no válido.");
        }
        await sql`update conversations set assigned_to = ${to || null} where id = ${conv.id}`;
        break;
      }
      case "pause": {
        const hours = z.coerce.number().int().min(1).max(72).parse(str(fd, "hours"));
        await sql`update conversations set ai_paused_until = now() + make_interval(hours => ${hours}) where id = ${conv.id}`;
        break;
      }
      case "read":
        await sql`update conversations set unread_count = 0 where id = ${conv.id}`;
        return { message: "" };
      default:
        throw new UserError("Operación no válida.");
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: `conversation.${op}`, entity: "conversation", entityId: conv.id });
    revalidatePath(`/inbox/${conv.id}`);
    revalidatePath("/inbox");
    return "Actualizado";
  });
}

export async function addCustomerNote(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const body = str(fd, "body").slice(0, 2000);
    if (!body) throw new UserError("La nota está vacía.");
    const [c] = await db()`select id from customers where id = ${uuid.parse(str(fd, "customer_id"))} and org_id = ${ctx.orgId}`;
    if (!c) throw new UserError("Cliente no encontrado.");
    await db()`insert into customer_notes(org_id, customer_id, author_id, body) values (${ctx.orgId}, ${c.id}, ${ctx.user.id}, ${body})`;
    revalidatePath("/inbox", "layout");
    revalidatePath(`/crm/${c.id}`);
    return "Nota guardada";
  });
}

export async function updateCustomer(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const id = uuid.parse(str(fd, "customer_id"));
    const stage = str(fd, "stage");
    if (stage && !STAGES.some((s) => s.id === stage)) throw new UserError("Etapa no válida.");
    const name = str(fd, "name").slice(0, 120) || null;
    const email = str(fd, "email") ? z.string().email("Email no válido").parse(str(fd, "email")) : null;
    const tags = str(fd, "tags").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20);
    const r = await db()`update customers set
        name = ${name}, email = ${email}, tags = ${tags},
        stage = coalesce(${stage || null}, stage),
        stage_locked = case when ${stage || null}::text is not null and ${stage || null}::text <> stage then true else stage_locked end
      where id = ${id} and org_id = ${ctx.orgId} returning id`;
    if (!r.length) throw new UserError("Cliente no encontrado.");
    revalidatePath("/inbox", "layout");
    revalidatePath("/crm");
    return "Cliente actualizado";
  });
}

export async function saveQuickReply(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const shortcut = z.string().regex(/^[a-z0-9_-]{2,30}$/, "Atajo: 2-30 letras minúsculas, números, guion").parse(str(fd, "shortcut").replace(/^\//, "").toLowerCase());
    const body = z.string().min(1).max(2000).parse(str(fd, "body"));
    await db()`insert into quick_replies(org_id, shortcut, body) values (${ctx.orgId}, ${shortcut}, ${body})
      on conflict (org_id, shortcut) do update set body = excluded.body`;
    revalidatePath("/inbox", "layout");
    revalidatePath("/settings/quick-replies");
    return "Respuesta rápida guardada";
  });
}

export async function deleteQuickReply(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    await db()`delete from quick_replies where id = ${uuid.parse(str(fd, "id"))} and org_id = ${ctx.orgId}`;
    revalidatePath("/settings/quick-replies");
    return "Eliminada";
  });
}
