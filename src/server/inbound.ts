import { db, type Tx } from "@/lib/db";
import { logger } from "@/lib/logger";
import { truncate } from "@/lib/text";
import { enqueueConversation, enqueueMedia } from "@/queue/queues";
import type { WebhookEvent, NormalizedMessage } from "@/whatsapp/webhook";
import { detectOptIn, detectOptOut } from "@/domain/handoff/detector";
import { accountByPhoneNumberId } from "./whatsapp-accounts";
import { notify } from "./notifications";
import { recordUsage } from "./usage";
import { audit } from "./audit";
import { queueAndSend } from "./messaging";

const STATUS_RANK: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4, failed: 5 };

function previewOf(m: NormalizedMessage): string {
  if (m.text) return truncate(m.text, 140);
  return { audio: "🎤 Nota de voz", image: "📷 Imagen", video: "🎬 Vídeo", document: "📄 Documento", sticker: "Sticker", location: "📍 Ubicación" }[m.type] ?? `[${m.type}]`;
}

async function upsertCustomerAndConversation(tx: Tx, orgId: string, accountId: string, waId: string, profileName: string | null, at: Date, inbound: boolean) {
  const [settings] = await tx`select default_mode from ai_settings where org_id = ${orgId}`;
  const [customer] = await tx`
    insert into customers(org_id, wa_id, profile_name, last_contact_at, last_inbound_at)
    values (${orgId}, ${waId}, ${profileName}, ${at}, ${inbound ? at : null})
    on conflict (org_id, wa_id) do update set
      profile_name = coalesce(excluded.profile_name, customers.profile_name),
      last_contact_at = greatest(customers.last_contact_at, excluded.last_contact_at),
      last_inbound_at = case when ${inbound} then greatest(coalesce(customers.last_inbound_at, excluded.last_contact_at), excluded.last_contact_at) else customers.last_inbound_at end
    returning id, stage, erased_at`;
  const [conv] = await tx`
    insert into conversations(org_id, customer_id, whatsapp_account_id, mode, last_inbound_at)
    values (${orgId}, ${customer.id}, ${accountId}, ${settings?.default_mode ?? "auto"}, ${inbound ? at : null})
    on conflict (customer_id, whatsapp_account_id) do update set updated_at = now()
    returning *, (xmax = 0) as created`;
  return { customer, conv };
}

/** Procesa un evento de webhook ya persistido. Idempotente. */
export async function handleWebhookEvent(e: WebhookEvent): Promise<void> {
  const sql = db();
  switch (e.kind) {
    case "message": {
      const acc = await accountByPhoneNumberId(e.phoneNumberId);
      if (!acc) {
        logger.warn({ phoneNumberId: e.phoneNumberId }, "Mensaje para un número no registrado");
        return;
      }
      const m = e.message;
      const result = await sql.begin(async (tx: Tx) => {
        const { customer, conv } = await upsertCustomerAndConversation(tx, acc.org_id, acc.id, m.waId, e.profileName, m.timestamp, true);
        const needsMedia = !!m.media?.id && ["audio", "image", "document", "video", "sticker"].includes(m.type);
        const isReaction = m.type === "reaction";
        const inserted = await tx`
          insert into messages(org_id, conversation_id, direction, sender, type, body, media, wa_message_id, reply_to_wa_id, status, created_at, processed_at, ai_meta)
          values (${acc.org_id}, ${conv.id}, 'in', 'customer', ${m.type}, ${m.text}, ${m.media ? tx.json({ ...m.media, wa_media_id: m.media.id, status: needsMedia ? "pending" : "none" } as never) : null},
                  ${m.waMessageId}, ${m.replyToWaId}, 'received', ${m.timestamp}, ${isReaction ? m.timestamp : null},
                  ${m.referral || m.interactiveId ? tx.json({ referral: m.referral, interactive_id: m.interactiveId } as never) : null})
          on conflict (org_id, wa_message_id) where wa_message_id is not null do nothing
          returning id`;
        if (!inserted.length) return null; // duplicado
        await tx`update conversations set last_message_at = greatest(coalesce(last_message_at, ${m.timestamp}), ${m.timestamp}),
                   last_inbound_at = greatest(coalesce(last_inbound_at, ${m.timestamp}), ${m.timestamp}),
                   last_message_preview = ${previewOf(m)}, unread_count = unread_count + 1,
                   status = case when status = 'closed' then 'open' else status end
                 where id = ${conv.id}`;
        // Reactivación de cliente "perdido" que vuelve a escribir
        if (customer.stage === "lost") await tx`update customers set stage = 'interested' where id = ${customer.id} and not stage_locked`;
        return { messageId: inserted[0].id as string, conversationId: conv.id as string, customerId: customer.id as string, needsMedia, isReaction };
      });
      if (!result) return;

      // Bajas / altas de comunicaciones comerciales (RGPD + políticas de WhatsApp)
      if (m.text && detectOptOut(m.text)) {
        await sql`update customers set marketing_opt_in = false, opted_out_at = now() where id = ${result.customerId}`;
        await sql`insert into consents(org_id, customer_id, kind, granted, source, evidence) values (${acc.org_id}, ${result.customerId}, 'marketing', false, 'whatsapp_keyword', ${m.text}),
          (${acc.org_id}, ${result.customerId}, 'followups', false, 'whatsapp_keyword', ${m.text})`;
        await sql`update automation_runs set status = 'cancelled', result = 'baja del cliente' where customer_id = ${result.customerId} and status = 'scheduled'`;
        await sql`update messages set processed_at = now() where id = ${result.messageId}`;
        await queueAndSend([{ orgId: acc.org_id, conversationId: result.conversationId, sender: "system", body: "Hecho: no te enviaremos más mensajes comerciales ni recordatorios. Si nos escribes, te seguiremos atendiendo encantados.", idempotencyKey: `optout:${m.waMessageId}` }]);
        await audit({ orgId: acc.org_id, actorType: "webhook", action: "customer.opt_out", entity: "customer", entityId: result.customerId });
        return;
      }
      if (m.text && detectOptIn(m.text)) {
        await sql`update customers set marketing_opt_in = true, marketing_opt_in_at = now(), opted_out_at = null where id = ${result.customerId}`;
        await sql`insert into consents(org_id, customer_id, kind, granted, source, evidence) values (${acc.org_id}, ${result.customerId}, 'marketing', true, 'whatsapp_keyword', ${m.text})`;
      }
      if (result.isReaction) return;
      if (result.needsMedia) await enqueueMedia(result.messageId);
      const [s] = await sql`select aggregation_window_seconds from ai_settings where org_id = ${acc.org_id}`;
      await enqueueConversation(result.conversationId, (s?.aggregation_window_seconds ?? 8) * 1000);
      return;
    }

    case "echo": {
      // Mensaje enviado por el vendedor desde la app WhatsApp Business (coexistencia):
      // es una intervención humana => la IA se detiene en esta conversación.
      const acc = await accountByPhoneNumberId(e.phoneNumberId);
      if (!acc) return;
      const m = e.message;
      const exists = await sql`select 1 from messages where org_id = ${acc.org_id} and wa_message_id = ${m.waMessageId}`;
      if (exists.length) return;
      await sql.begin(async (tx: Tx) => {
        const { conv } = await upsertCustomerAndConversation(tx, acc.org_id, acc.id, m.waId, null, m.timestamp, false);
        await tx`insert into messages(org_id, conversation_id, direction, sender, type, body, media, wa_message_id, status, created_at)
          values (${acc.org_id}, ${conv.id}, 'out', 'phone_app', ${m.type}, ${m.text}, ${m.media ? tx.json(m.media as never) : null}, ${m.waMessageId}, 'sent', ${m.timestamp})
          on conflict do nothing`;
        await tx`update messages set processed_at = now() where conversation_id = ${conv.id} and direction = 'in' and processed_at is null`;
        await tx`update ai_drafts set status = 'superseded' where conversation_id = ${conv.id} and status = 'pending'`;
        await tx`update conversations set mode = 'manual', handoff_reason = coalesce(handoff_reason, 'seller_intervened'), unread_count = 0,
                   last_message_at = greatest(coalesce(last_message_at, ${m.timestamp}), ${m.timestamp}), last_message_preview = ${previewOf(m)}
                 where id = ${conv.id}`;
        if (conv.mode !== "manual") {
          await notify({ orgId: acc.org_id, kind: "seller_intervened", title: "IA en pausa: respondiste desde el móvil", body: "La conversación pasa a modo manual para evitar respuestas duplicadas.", conversationId: conv.id, link: `/inbox/${conv.id}` }, tx);
        }
      });
      return;
    }

    case "history": {
      const acc = await accountByPhoneNumberId(e.phoneNumberId);
      if (!acc) return;
      const m = e.message;
      await sql.begin(async (tx: Tx) => {
        const { conv } = await upsertCustomerAndConversation(tx, acc.org_id, acc.id, m.waId, null, m.timestamp, !e.fromBusiness);
        await tx`insert into messages(org_id, conversation_id, direction, sender, type, body, wa_message_id, status, created_at, processed_at)
          values (${acc.org_id}, ${conv.id}, ${e.fromBusiness ? "out" : "in"}, ${e.fromBusiness ? "phone_app" : "customer"}, ${m.type}, ${m.text}, ${m.waMessageId},
                  ${e.fromBusiness ? "sent" : "received"}, ${m.timestamp}, now())
          on conflict do nothing`;
        await tx`update conversations set last_message_at = greatest(coalesce(last_message_at, ${m.timestamp}), ${m.timestamp}) where id = ${conv.id}`;
      });
      return;
    }

    case "status": {
      const acc = await accountByPhoneNumberId(e.phoneNumberId);
      if (!acc) return;
      const [msg] = await sql`select id, status, conversation_id, ai_meta from messages where org_id = ${acc.org_id} and wa_message_id = ${e.waMessageId}`;
      if (!msg) return;
      if (e.status === "failed" || (STATUS_RANK[e.status] ?? 0) > (STATUS_RANK[msg.status] ?? 0)) {
        await sql`update messages set status = ${e.status === "deleted" ? msg.status : e.status}, status_updated_at = ${e.timestamp},
                   error = ${e.error ? `${e.error.code} · ${e.error.title}${e.error.details ? ` · ${e.error.details}` : ""}` : null}
                 where id = ${msg.id}`;
      }
      if (e.status === "failed") {
        const window = e.error?.code === 131047;
        await notify({
          orgId: acc.org_id,
          kind: "delivery_failed",
          priority: "high",
          title: window ? "Mensaje no entregado: ventana de 24 h cerrada" : "Mensaje no entregado",
          body: window ? "El cliente no ha escrito en las últimas 24 h. Usa una plantilla aprobada." : (e.error?.title ?? "Error de entrega"),
          conversationId: msg.conversation_id,
          link: `/inbox/${msg.conversation_id}`,
        });
      }
      // Coste de WhatsApp: sólo mensajes facturables, una vez por mensaje
      if (e.pricing?.billable && e.pricing.category && !(msg.ai_meta as { billed?: boolean } | null)?.billed) {
        const [org] = await sql`select wa_rates from organizations where id = ${acc.org_id}`;
        const rates = (org?.wa_rates ?? {}) as Record<string, number | string>;
        const rate = Number(rates[e.pricing.category] ?? 0);
        await recordUsage({ orgId: acc.org_id, kind: "whatsapp", provider: "meta", model: e.pricing.category, units: 1, costMicros: Math.round(rate * 1e6), currency: String(rates.currency ?? "USD"), conversationId: msg.conversation_id, meta: e.pricing });
        await sql`update messages set ai_meta = coalesce(ai_meta, '{}'::jsonb) || '{"billed":true}'::jsonb where id = ${msg.id}`;
      }
      return;
    }

    case "account_update": {
      const accs = await sql`select id, org_id, status from whatsapp_accounts where waba_id = ${e.wabaId}`;
      for (const a of accs) {
        if (e.event === "ACCOUNT_OFFBOARDED" || e.event === "DISABLED_UPDATE" || e.event === "ACCOUNT_DELETED") {
          await sql`update whatsapp_accounts set status = 'offboarded', last_error = ${e.event} where id = ${a.id}`;
          await notify({ orgId: a.org_id, kind: "wa_account", priority: "urgent", title: "WhatsApp desconectado", body: `Meta ha notificado ${e.event}. Revisa la conexión en Ajustes → WhatsApp.`, link: "/settings/whatsapp" });
        } else if (e.event === "ACCOUNT_RECONNECTED") {
          await sql`update whatsapp_accounts set status = 'connected', last_error = null where id = ${a.id}`;
        }
        await audit({ orgId: a.org_id, actorType: "webhook", action: `whatsapp.account_update.${e.event}`, entity: "whatsapp_account", entityId: a.id, data: e.raw });
      }
      return;
    }

    case "template_status": {
      await sql`update message_templates t set status = ${e.status}, synced_at = now()
        from whatsapp_accounts a where a.id = t.whatsapp_account_id and a.waba_id = ${e.wabaId} and t.name = ${e.name} and t.language = ${e.language}`;
      return;
    }

    default:
      return;
  }
}
