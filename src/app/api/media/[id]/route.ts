import { db } from "@/lib/db";
import { signedUrl, type Bucket } from "@/lib/storage";
import { orgContext } from "@/server/auth";
import { accountById, clientFor } from "@/server/whatsapp-accounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sirve los adjuntos de un mensaje sólo a miembros de la empresa propietaria. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await orgContext();
  if (!ctx) return new Response("No autorizado", { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("No encontrado", { status: 404 });
  const sql = db();
  const [m] = await sql`select m.media, m.type, c.whatsapp_account_id from messages m join conversations c on c.id = m.conversation_id
    where m.id = ${id} and m.org_id = ${ctx.orgId}`;
  if (!m?.media) return new Response("No encontrado", { status: 404 });
  const media = m.media as Record<string, string>;
  const headers = { "cache-control": "private, max-age=300" };
  if (media.storage_path) {
    const url = await signedUrl((media.bucket as Bucket) ?? "chat-media", media.storage_path, 600);
    if (url) return Response.redirect(url, 302);
  }
  if (media.product_media_id) {
    const [pm] = await sql`select url, storage_path from product_media where id = ${media.product_media_id} and org_id = ${ctx.orgId}`;
    const url = pm?.storage_path ? await signedUrl("product-media", pm.storage_path, 600) : pm?.url;
    if (url) return Response.redirect(url, 302);
  }
  if (media.link) return Response.redirect(media.link, 302);
  if (media.wa_media_id) {
    const acc = await accountById(m.whatsapp_account_id);
    if (!acc) return new Response("Cuenta no disponible", { status: 404 });
    try {
      const { data, mimeType } = await clientFor(acc).downloadMedia(media.wa_media_id);
      return new Response(new Uint8Array(data), { headers: { ...headers, "content-type": mimeType, "content-disposition": "inline" } });
    } catch {
      return new Response("El archivo ya no está disponible en WhatsApp", { status: 410 });
    }
  }
  return new Response("No encontrado", { status: 404 });
}
