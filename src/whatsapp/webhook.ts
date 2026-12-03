import { z } from "zod";
import { hmacSha256Hex, safeEqual } from "@/lib/crypto";

/** Verifica X-Hub-Signature-256 (HMAC-SHA256 del cuerpo crudo con el App Secret). */
export function verifyMetaSignature(rawBody: string | Buffer, header: string | null, appSecret: string): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = `sha256=${hmacSha256Hex(appSecret, rawBody)}`;
  return safeEqual(expected, header);
}

export type MediaRef = { id: string; mime_type?: string; sha256?: string; caption?: string; filename?: string; voice?: boolean };

export interface NormalizedMessage {
  waMessageId: string;
  waId: string; // número del cliente
  timestamp: Date;
  type: string;
  text: string | null;
  media: MediaRef | null;
  replyToWaId: string | null;
  interactiveId: string | null;
  referral: Record<string, unknown> | null;
  reaction: { message_id: string; emoji?: string } | null;
}

export type WebhookEvent =
  | { kind: "message"; phoneNumberId: string; profileName: string | null; message: NormalizedMessage }
  | { kind: "echo"; phoneNumberId: string; message: NormalizedMessage } // enviado desde la app WhatsApp Business (coexistencia)
  | { kind: "history"; phoneNumberId: string; message: NormalizedMessage; fromBusiness: boolean }
  | {
      kind: "status";
      phoneNumberId: string;
      waMessageId: string;
      status: "sent" | "delivered" | "read" | "failed" | "deleted";
      timestamp: Date;
      recipient: string;
      error: { code: number; title: string; details?: string } | null;
      pricing: { billable?: boolean; category?: string; type?: string; pricing_model?: string } | null;
    }
  | { kind: "account_update"; wabaId: string; event: string; phoneNumber: string | null; raw: unknown }
  | { kind: "template_status"; wabaId: string; name: string; language: string; status: string; reason: string | null }
  | { kind: "unknown"; field: string };

const looseObj = z.record(z.string(), z.unknown());
const payloadSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(),
      changes: z.array(z.object({ field: z.string(), value: looseObj })),
    }),
  ),
});

function ts(v: unknown): Date {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

type RawMsg = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function normalizeMessage(m: RawMsg, waIdField: "from" | "to" = "from"): NormalizedMessage {
  const type: string = m.type ?? "unsupported";
  let text: string | null = null;
  let media: MediaRef | null = null;
  let interactiveId: string | null = null;
  switch (type) {
    case "text":
      text = m.text?.body ?? null;
      break;
    case "image":
    case "video":
    case "audio":
    case "document":
    case "sticker": {
      const x = m[type] ?? {};
      media = { id: x.id, mime_type: x.mime_type, sha256: x.sha256, caption: x.caption, filename: x.filename, voice: x.voice };
      text = x.caption ?? null;
      break;
    }
    case "location": {
      const l = m.location ?? {};
      text = [l.name, l.address, `(${l.latitude}, ${l.longitude})`].filter(Boolean).join(" · ");
      break;
    }
    case "contacts":
      text = (m.contacts ?? []).map((c: RawMsg) => `${c.name?.formatted_name ?? ""} ${(c.phones ?? []).map((p: RawMsg) => p.phone).join(", ")}`).join("; ");
      break;
    case "interactive": {
      const i = m.interactive ?? {};
      const r = i.button_reply ?? i.list_reply ?? i.nfm_reply;
      interactiveId = r?.id ?? null;
      text = r?.title ?? r?.body ?? null;
      break;
    }
    case "button":
      text = m.button?.text ?? null;
      interactiveId = m.button?.payload ?? null;
      break;
    case "reaction":
      text = m.reaction?.emoji ?? null;
      break;
    case "order":
      text = `Pedido desde catálogo: ${(m.order?.product_items ?? []).map((p: RawMsg) => `${p.quantity}× ${p.product_retailer_id}`).join(", ")}`;
      break;
    default:
      text = null;
  }
  return {
    waMessageId: m.id,
    waId: String(m[waIdField] ?? ""),
    timestamp: ts(m.timestamp),
    type: ["text", "image", "audio", "video", "document", "sticker", "location", "contacts", "interactive", "button", "reaction"].includes(type)
      ? type
      : "unsupported",
    text,
    media,
    replyToWaId: m.context?.id ?? null,
    interactiveId,
    referral: m.referral ?? null,
    reaction: type === "reaction" ? { message_id: m.reaction?.message_id, emoji: m.reaction?.emoji } : null,
  };
}

/** Convierte un payload de webhook de Meta en eventos internos tipados. */
export function parseWebhook(body: unknown): WebhookEvent[] {
  const parsed = payloadSchema.safeParse(body);
  if (!parsed.success || parsed.data.object !== "whatsapp_business_account") return [];
  const events: WebhookEvent[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const v = change.value as RawMsg;
      const phoneNumberId: string = v.metadata?.phone_number_id ?? "";
      switch (change.field) {
        case "messages": {
          const contacts: RawMsg[] = v.contacts ?? [];
          for (const m of (v.messages ?? []) as RawMsg[]) {
            const contact = contacts.find((c) => c.wa_id === m.from) ?? contacts[0];
            events.push({ kind: "message", phoneNumberId, profileName: contact?.profile?.name ?? null, message: normalizeMessage(m) });
          }
          for (const s of (v.statuses ?? []) as RawMsg[]) {
            const err = s.errors?.[0];
            events.push({
              kind: "status",
              phoneNumberId,
              waMessageId: s.id,
              status: s.status,
              timestamp: ts(s.timestamp),
              recipient: s.recipient_id,
              error: err ? { code: err.code, title: err.title, details: err.error_data?.details } : null,
              pricing: s.pricing ?? null,
            });
          }
          break;
        }
        case "smb_message_echoes": {
          for (const m of (v.message_echoes ?? []) as RawMsg[]) {
            events.push({ kind: "echo", phoneNumberId, message: normalizeMessage(m, "to") });
          }
          break;
        }
        case "history": {
          for (const h of (v.history ?? []) as RawMsg[]) {
            for (const thread of (h.threads ?? []) as RawMsg[]) {
              for (const m of (thread.messages ?? []) as RawMsg[]) {
                const fromBusiness = String(m.from) !== String(thread.id);
                const nm = normalizeMessage({ ...m, from: thread.id });
                events.push({ kind: "history", phoneNumberId, message: nm, fromBusiness });
              }
            }
          }
          break;
        }
        case "account_update":
          events.push({ kind: "account_update", wabaId: entry.id, event: String(v.event ?? ""), phoneNumber: v.phone_number ?? null, raw: v });
          break;
        case "message_template_status_update":
          events.push({
            kind: "template_status",
            wabaId: entry.id,
            name: v.message_template_name,
            language: v.message_template_language,
            status: v.event,
            reason: v.reason ?? null,
          });
          break;
        default:
          events.push({ kind: "unknown", field: change.field });
      }
    }
  }
  return events;
}

/** Clave de idempotencia por evento para descartar webhooks duplicados. */
export function eventKey(e: WebhookEvent): string {
  switch (e.kind) {
    case "message":
    case "echo":
    case "history":
      return `${e.kind}:${e.message.waMessageId}`;
    case "status":
      return `status:${e.waMessageId}:${e.status}`;
    case "account_update":
      return `account:${e.wabaId}:${e.event}:${e.phoneNumber ?? ""}:${Date.now() - (Date.now() % 60000)}`;
    case "template_status":
      return `tpl:${e.wabaId}:${e.name}:${e.language}:${e.status}`;
    default:
      return `unknown:${crypto.randomUUID()}`;
  }
}
