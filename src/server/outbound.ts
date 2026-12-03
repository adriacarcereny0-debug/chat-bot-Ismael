import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { withLock } from "@/lib/redis";
import { signedUrl, type Bucket } from "@/lib/storage";
import { WhatsAppApiError, type OutboundPayload } from "@/whatsapp/client";
import { isWindowOpen } from "@/whatsapp/window";
import { accountById, clientFor } from "./whatsapp-accounts";
import { notify } from "./notifications";
import { RetryLater } from "./errors";
import { loadGateContext } from "./send-gate";

type MsgRow = { id: string; type: string; body: string | null; media: Record<string, any> | null; sender: string; created_at: Date }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function mediaLink(m: MsgRow): Promise<{ link: string; filename?: string }> {
  const media = m.media ?? {};
  if (media.product_media_id) {
    const [pm] = await db()`select url, storage_path, mime_type from product_media where id = ${media.product_media_id}`;
    if (!pm) throw new Error("Medio de producto eliminado");
    if (pm.storage_path) {
      const url = await signedUrl("product-media", pm.storage_path, 3600);
      if (!url) throw new Error("Storage no configurado para firmar la URL");
      return { link: url };
    }
    return { link: pm.url };
  }
  if (media.storage_path) {
    const url = await signedUrl((media.bucket ?? "chat-media") as Bucket, media.storage_path, 3600);
    if (!url) throw new Error("Storage no configurado");
    return { link: url, filename: media.filename };
  }
  if (media.link) return { link: media.link, filename: media.filename };
  throw new Error("Mensaje multimedia sin origen");
}

export async function buildPayload(m: MsgRow): Promise<OutboundPayload> {
  switch (m.type) {
    case "text":
      return { type: "text", text: { body: m.body ?? "", preview_url: /https?:\/\//.test(m.body ?? "") } };
    case "image": {
      const { link } = await mediaLink(m);
      return { type: "image", image: { link, caption: m.body ?? undefined } };
    }
    case "video": {
      const { link } = await mediaLink(m);
      return { type: "video", video: { link, caption: m.body ?? undefined } };
    }
    case "document": {
      const { link, filename } = await mediaLink(m);
      return { type: "document", document: { link, caption: m.body ?? undefined, filename } };
    }
    case "template": {
      const t = m.media?.template as { name: string; language: string; components?: unknown[] };
      return { type: "template", template: { name: t.name, language: { code: t.language }, components: t.components } };
    }
    default:
      throw new Error(`Tipo de mensaje saliente no soportado: ${m.type}`);
  }
}

/**
 * Envía en orden los mensajes en cola de una conversación.
 * - Un único emisor por conversación (cerrojo) => orden garantizado.
 * - queued → sending → sent: nunca se reenvía un mensaje ya aceptado por Meta.
 * - Errores transitorios: el mensaje vuelve a la cola y el job se reintenta con backoff.
 */
export async function sendPending(conversationId: string): Promise<{ sent: number; failed: number }> {
  const res = await withLock(`lock:out:${conversationId}`, 120_000, async () => {
    const sql = db();
    const [conv] = await sql`select c.*, cu.wa_id, cu.erased_at from conversations c join customers cu on cu.id = c.customer_id where c.id = ${conversationId}`;
    if (!conv) return { sent: 0, failed: 0 };
    const account = await accountById(conv.whatsapp_account_id);
    const queued = (await sql`select id, type, body, media, sender, created_at from messages where conversation_id = ${conversationId} and direction = 'out' and status = 'queued' order by created_at, id`) as unknown as MsgRow[];
    if (!queued.length) return { sent: 0, failed: 0 };
    if (!conv.is_sandbox && (!account || account.status === "offboarded" || account.status === "disconnected")) {
      await sql`update messages set status = 'failed', error = 'Número de WhatsApp desconectado' where id = any(${queued.map((q) => q.id)}::uuid[])`;
      return { sent: 0, failed: queued.length };
    }
    if (conv.erased_at) {
      await sql`update messages set status = 'cancelled', error = 'Cliente eliminado (RGPD)' where id = any(${queued.map((q) => q.id)}::uuid[])`;
      return { sent: 0, failed: queued.length };
    }
    const client = account ? clientFor(account) : null;
    let sent = 0;
    let failed = 0;
    for (const m of queued) {
      const claimed = await sql`update messages set status = 'sending', status_updated_at = now() where id = ${m.id} and status = 'queued' returning id`;
      if (!claimed.length) continue;
      // Puerta final: se reevalúa por mensaje (baja, intervención humana, parada de emergencia, modo prueba)
      const gate = await loadGateContext(conversationId, sql);
      const decision = gate ? gate(m.sender, m.created_at) : ({ action: "cancel", reason: "Conversación no disponible" } as const);
      if (decision.action === "cancel") {
        await sql`update messages set status = 'cancelled', error = ${decision.reason}, status_updated_at = now() where id = ${m.id}`;
        logger.info({ messageId: m.id, reason: decision.reason }, "Envío cancelado por la puerta de seguridad");
        continue;
      }
      if (decision.action === "simulate") {
        await sql`update messages set status = 'simulated', error = ${decision.reason}, status_updated_at = now() where id = ${m.id}`;
        sent++;
        continue;
      }
      if (m.type !== "template" && !isWindowOpen(conv.last_inbound_at)) {
        await sql`update messages set status = 'failed', error = 'Fuera de la ventana de 24 h: requiere plantilla aprobada' where id = ${m.id}`;
        failed++;
        await notify({ orgId: conv.org_id, kind: "window_closed", priority: "high", title: "Ventana de 24 h cerrada", body: "Usa una plantilla aprobada para retomar el contacto.", conversationId, link: `/inbox/${conversationId}` });
        continue;
      }
      try {
        const payload = await buildPayload(m);
        if (!client) throw new Error("Número de WhatsApp no disponible");
        const wamid = await client.send(conv.wa_id, payload);
        await sql`update messages set status = 'sent', wa_message_id = ${wamid}, status_updated_at = now(), error = null where id = ${m.id}`;
        sent++;
      } catch (e) {
        if (e instanceof WhatsAppApiError && e.retryable) {
          await sql`update messages set status = 'queued', error = ${`Reintentando: ${e.message}`} where id = ${m.id}`;
          throw new RetryLater(e.code === 131056 ? 10_000 : 3000, e.message);
        }
        if (e instanceof WhatsAppApiError && e.authError) {
          await sql`update whatsapp_accounts set status = 'error', last_error = ${e.message} where id = ${account!.id}`;
          await notify({ orgId: conv.org_id, kind: "wa_account", priority: "urgent", title: "Token de WhatsApp no válido", body: "Vuelve a conectar el número en Ajustes → WhatsApp.", link: "/settings/whatsapp" });
        }
        // Error de red ambiguo: Meta pudo aceptarlo. No se reenvía automáticamente para evitar duplicados.
        const ambiguous = !(e instanceof WhatsAppApiError) && /abort|timeout|network|fetch failed/i.test((e as Error).message);
        await sql`update messages set status = 'failed', error = ${ambiguous ? `Estado incierto (posible envío): ${(e as Error).message}` : (e as Error).message} where id = ${m.id}`;
        failed++;
        logger.warn({ err: e, messageId: m.id }, "Mensaje saliente fallido");
      }
    }
    return { sent, failed };
  });
  if (!res.acquired) throw new RetryLater(2000, "Envío en curso");
  return res.value!;
}
