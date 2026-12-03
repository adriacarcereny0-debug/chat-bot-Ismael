import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { uploadObject } from "@/lib/storage";
import { describeImage, transcribeAudio } from "@/ai/media";
import { accountById, clientFor } from "./whatsapp-accounts";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "video/mp4": "mp4", "application/pdf": "pdf" };

/** Descarga el medio de Meta, lo guarda en Storage y lo transcribe / describe. */
export async function processMedia(messageId: string): Promise<void> {
  const sql = db();
  const [m] = await sql`select m.*, c.whatsapp_account_id from messages m join conversations c on c.id = m.conversation_id where m.id = ${messageId}`;
  if (!m || !m.media?.wa_media_id || m.media.status === "done") return;
  const account = await accountById(m.whatsapp_account_id);
  if (!account) return;
  const setMedia = (patch: Record<string, unknown>) => sql`update messages set media = media || ${sql.json(patch as never)} where id = ${messageId}`;
  try {
    const { data, mimeType, sha256 } = await clientFor(account).downloadMedia(m.media.wa_media_id);
    const base = mimeType.split(";")[0].trim();
    let storagePath: string | null = null;
    try {
      storagePath = await uploadObject("chat-media", `${m.org_id}/${m.conversation_id}/${messageId}.${EXT[base] ?? "bin"}`, data, base);
    } catch (e) {
      logger.warn({ err: e }, "No se pudo guardar el medio en Storage");
    }
    let transcript: string | null = null;
    const [settings] = await sql`select provider, model, model_economy, routing_enabled from ai_settings where org_id = ${m.org_id}`;
    if (m.type === "audio") transcript = await transcribeAudio(m.org_id, data, base, m.conversation_id);
    else if ((m.type === "image" || m.type === "sticker") && /image\/(jpeg|png|webp|gif)/.test(base) && data.length < 5 * 1024 * 1024) {
      transcript = await describeImage(m.org_id, settings as { provider: "anthropic" | "openai"; model: string; model_economy: string | null; routing_enabled: boolean }, data, base, m.conversation_id);
    }
    await sql`update messages set transcript = coalesce(${transcript}, transcript) where id = ${messageId}`;
    await setMedia({ status: transcript || m.type === "video" || m.type === "document" ? "done" : "unprocessed", storage_path: storagePath, mime_type: base, sha256, size: data.length });
  } catch (e) {
    logger.error({ err: e, messageId }, "Error procesando medio");
    await setMedia({ status: "failed", error: (e as Error).message });
    throw e;
  }
}
