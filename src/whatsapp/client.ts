import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Cliente de la API oficial de WhatsApp Business Cloud (Meta Graph API).
 * Documentación: https://developers.facebook.com/documentation/business-messaging/whatsapp
 */

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: number,
    public readonly subcode?: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "WhatsAppApiError";
  }

  /** Errores transitorios que merecen reintento con backoff. */
  get retryable(): boolean {
    if (this.status >= 500 || this.status === 429) return true;
    return [1, 2, 4, 17, 80007, 130429, 131000, 131016, 131056, 133004].includes(this.code ?? -1);
  }

  /** Fuera de la ventana de 24 h: hace falta una plantilla aprobada. */
  get outsideWindow(): boolean {
    return this.code === 131047;
  }

  /** Token caducado / revocado. */
  get authError(): boolean {
    return this.code === 190 || this.status === 401;
  }
}

export type OutboundPayload =
  | { type: "text"; text: { body: string; preview_url?: boolean } }
  | { type: "image"; image: { link?: string; id?: string; caption?: string } }
  | { type: "video"; video: { link?: string; id?: string; caption?: string } }
  | { type: "document"; document: { link?: string; id?: string; caption?: string; filename?: string } }
  | { type: "audio"; audio: { link?: string; id?: string } }
  | {
      type: "template";
      template: { name: string; language: { code: string }; components?: unknown[] };
    }
  | { type: "interactive"; interactive: Record<string, unknown> }
  | { type: "reaction"; reaction: { message_id: string; emoji: string } };

export interface WhatsAppCredentials {
  phoneNumberId: string;
  accessToken: string;
  wabaId?: string;
}

export class WhatsAppClient {
  private readonly base: string;

  constructor(private readonly creds: WhatsAppCredentials, private readonly fetchImpl: typeof fetch = fetch) {
    const e = env();
    this.base = `${e.META_GRAPH_BASE_URL.replace(/\/$/, "")}/${e.META_GRAPH_VERSION}`;
  }

  private async request<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.creds.accessToken}` };
    let body = init.body;
    if (init.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.json);
    }
    const res = await this.fetchImpl(`${this.base}${path}`, {
      ...init,
      body,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      signal: init.signal ?? AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const err = (data as { error?: { message?: string; code?: number; error_subcode?: number; error_data?: unknown } })?.error;
      throw new WhatsAppApiError(err?.message ?? `HTTP ${res.status}`, res.status, err?.code, err?.error_subcode, err?.error_data ?? data);
    }
    return data as T;
  }

  /** Envía un mensaje. Devuelve el wamid asignado por Meta. */
  async send(to: string, payload: OutboundPayload, opts: { replyTo?: string } = {}): Promise<string> {
    const body: Record<string, unknown> = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      ...payload,
    };
    if (opts.replyTo) body.context = { message_id: opts.replyTo };
    const res = await this.request<{ messages: { id: string }[] }>(`/${this.creds.phoneNumberId}/messages`, {
      method: "POST",
      json: body,
    });
    const id = res.messages?.[0]?.id;
    if (!id) throw new WhatsAppApiError("Respuesta de envío sin id de mensaje", 500);
    return id;
  }

  /** Marca como leído y muestra el indicador "escribiendo…" (máx. 25 s). */
  async markReadWithTyping(messageId: string): Promise<void> {
    await this.request(`/${this.creds.phoneNumberId}/messages`, {
      method: "POST",
      json: { messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } },
    }).catch((e) => logger.warn({ err: e }, "No se pudo marcar como leído"));
  }

  async getMediaInfo(mediaId: string): Promise<{ url: string; mime_type: string; sha256: string; file_size: number }> {
    return this.request(`/${mediaId}`);
  }

  /** Descarga binaria de un medio recibido (requiere el token). */
  async downloadMedia(mediaId: string, maxBytes = 25 * 1024 * 1024): Promise<{ data: Buffer; mimeType: string; sha256: string }> {
    const info = await this.getMediaInfo(mediaId);
    if (info.file_size > maxBytes) throw new WhatsAppApiError("Archivo demasiado grande", 413);
    const res = await this.fetchImpl(info.url, {
      headers: { Authorization: `Bearer ${this.creds.accessToken}` },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new WhatsAppApiError(`Descarga de medio fallida: HTTP ${res.status}`, res.status);
    return { data: Buffer.from(await res.arrayBuffer()), mimeType: info.mime_type, sha256: info.sha256 };
  }

  /** Sube un archivo a Meta y devuelve el media id reutilizable (30 días). */
  async uploadMedia(data: Buffer, mimeType: string, filename: string): Promise<string> {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", mimeType);
    form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), filename);
    const res = await this.request<{ id: string }>(`/${this.creds.phoneNumberId}/media`, { method: "POST", body: form });
    return res.id;
  }

  async getPhoneNumber(): Promise<{
    display_phone_number: string;
    verified_name: string;
    quality_rating?: string;
    messaging_limit_tier?: string;
    platform_type?: string;
    is_on_biz_app?: boolean;
  }> {
    return this.request(
      `/${this.creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,platform_type,is_on_biz_app`,
    );
  }

  async listTemplates(): Promise<
    { id: string; name: string; language: string; status: string; category: string; components: unknown[] }[]
  > {
    if (!this.creds.wabaId) throw new Error("wabaId requerido");
    const out: { id: string; name: string; language: string; status: string; category: string; components: unknown[] }[] = [];
    let path: string | null = `/${this.creds.wabaId}/message_templates?limit=100&fields=id,name,language,status,category,components`;
    while (path) {
      const page: { data: typeof out; paging?: { next?: string } } = await this.request(path);
      out.push(...page.data);
      path = page.paging?.next ? page.paging.next.replace(/^https:\/\/[^/]+\/v[\d.]+/, "") : null;
    }
    return out;
  }

  /** Suscribe nuestra app a los webhooks de la WABA. */
  async subscribeApp(): Promise<void> {
    if (!this.creds.wabaId) throw new Error("wabaId requerido");
    await this.request(`/${this.creds.wabaId}/subscribed_apps`, { method: "POST" });
  }

  /** Registra el número en Cloud API (no aplica a números en coexistencia). */
  async registerNumber(pin: string): Promise<void> {
    await this.request(`/${this.creds.phoneNumberId}/register`, {
      method: "POST",
      json: { messaging_product: "whatsapp", pin },
    });
  }

  /** Coexistencia: solicita la sincronización de contactos / historial tras el onboarding. */
  async requestSmbSync(syncType: "smb_app_state_sync" | "history"): Promise<void> {
    await this.request(`/${this.creds.phoneNumberId}/smb_app_data`, {
      method: "POST",
      json: { messaging_product: "whatsapp", sync_type: syncType },
    });
  }
}

/** Intercambia el code de Embedded Signup por un token de negocio. */
export async function exchangeEmbeddedSignupCode(code: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const e = env();
  if (!e.META_APP_ID || !e.META_APP_SECRET) throw new Error("META_APP_ID y META_APP_SECRET son obligatorios");
  const url = new URL(`${e.META_GRAPH_BASE_URL}/${e.META_GRAPH_VERSION}/oauth/access_token`);
  url.searchParams.set("client_id", e.META_APP_ID);
  url.searchParams.set("client_secret", e.META_APP_SECRET);
  url.searchParams.set("code", code);
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json()) as { access_token?: string; error?: { message: string; code: number } };
  if (!res.ok || !data.access_token) {
    throw new WhatsAppApiError(data.error?.message ?? "No se pudo obtener el token", res.status, data.error?.code);
  }
  return data.access_token;
}
