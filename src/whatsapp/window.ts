/** Ventana de atención al cliente de WhatsApp: 24 h desde el último mensaje del cliente. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isWindowOpen(lastInboundAt: Date | string | null | undefined, now = new Date()): boolean {
  if (!lastInboundAt) return false;
  const t = typeof lastInboundAt === "string" ? new Date(lastInboundAt) : lastInboundAt;
  return now.getTime() - t.getTime() < SERVICE_WINDOW_MS - 60_000; // margen de 1 min
}

export function windowClosesAt(lastInboundAt: Date | string | null | undefined): Date | null {
  if (!lastInboundAt) return null;
  const t = typeof lastInboundAt === "string" ? new Date(lastInboundAt) : lastInboundAt;
  return new Date(t.getTime() + SERVICE_WINDOW_MS);
}

/** Normaliza un número a formato wa_id (dígitos, con prefijo de país). */
export function toWaId(phone: string, defaultCountryCode = "34"): string {
  let d = phone.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d.slice(1);
  if (d.startsWith("00")) return d.slice(2);
  if (d.length === 9) d = defaultCountryCode + d;
  return d;
}
