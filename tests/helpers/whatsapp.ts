import { hmacSha256Hex } from "@/lib/crypto";
import { setWhatsAppFetch } from "@/server/whatsapp-accounts";
import { PHONE_NUMBER_ID } from "./db";

export interface SentMessage {
  to: string;
  type: string;
  text?: string;
  link?: string;
  caption?: string;
  template?: string;
  wamid: string;
  at: number;
}

/** Servidor Graph API simulado (sin red). Permite inyectar fallos. */
export function fakeGraph(opts: { failNext?: { status: number; code: number }[]; latencyMs?: number } = {}) {
  const sent: SentMessage[] = [];
  const reads: string[] = [];
  const failures = [...(opts.failNext ?? [])];
  let n = 0;
  const f: typeof fetch = async (input, init) => {
    const url = String(input);
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    if (url.includes("/messages") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      if (body.status === "read") {
        reads.push(body.message_id);
        return Response.json({ success: true });
      }
      const fail = failures.shift();
      if (fail) return Response.json({ error: { message: "Simulated", code: fail.code } }, { status: fail.status });
      const wamid = `wamid.OUT${++n}`;
      sent.push({
        to: body.to,
        type: body.type,
        text: body.text?.body,
        link: body.image?.link ?? body.video?.link ?? body.document?.link,
        caption: body.image?.caption ?? body.video?.caption,
        template: body.template?.name,
        wamid,
        at: Date.now(),
      });
      return Response.json({ messaging_product: "whatsapp", messages: [{ id: wamid }] });
    }
    if (/\/MEDIA_/.test(url)) return Response.json({ url: "https://lookaside.test/file", mime_type: "audio/ogg", sha256: "x", file_size: 2048 });
    if (url.startsWith("https://lookaside.test/")) return new Response(new Uint8Array(2048));
    return Response.json({ error: { message: "not found", code: 100 } }, { status: 404 });
  };
  setWhatsAppFetch(f);
  return { sent, reads };
}

let seq = 0;
export function inboundPayload(from: string, text: string, opts: { id?: string; name?: string; type?: string; media?: Record<string, unknown>; ts?: number; phoneNumberId?: string } = {}) {
  const id = opts.id ?? `wamid.IN${Date.now()}${++seq}`;
  const type = opts.type ?? "text";
  const msg: Record<string, unknown> = { from, id, timestamp: String(opts.ts ?? Math.floor(Date.now() / 1000)), type };
  if (type === "text") msg.text = { body: text };
  else msg[type] = { ...(opts.media ?? {}), caption: text || undefined };
  return {
    id,
    body: {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABA1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { display_phone_number: "34600000000", phone_number_id: opts.phoneNumberId ?? PHONE_NUMBER_ID },
                contacts: [{ profile: { name: opts.name ?? "Cliente" }, wa_id: from }],
                messages: [msg],
              },
            },
          ],
        },
      ],
    },
  };
}

export function sign(raw: string) {
  return `sha256=${hmacSha256Hex(process.env.META_APP_SECRET!, raw)}`;
}
