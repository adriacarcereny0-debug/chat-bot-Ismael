import { formatMoney } from "./money";
export { formatMoney };

const rtf = new Intl.RelativeTimeFormat("es", { numeric: "auto" });

export function relTime(d: Date | string | null | undefined, now = Date.now()): string {
  if (!d) return "—";
  const s = Math.round((new Date(d).getTime() - now) / 1000);
  const a = Math.abs(s);
  if (a < 45) return "ahora";
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (a < 86400 * 7) return rtf.format(Math.round(s / 86400), "day");
  return new Date(d).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
}

export function shortTime(d: Date | string, tz?: string): string {
  const date = new Date(d);
  const today = new Date();
  const same = date.toDateString() === today.toDateString();
  return same
    ? date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: tz })
    : date.toLocaleDateString("es-ES", { day: "numeric", month: "short", timeZone: tz });
}

export function dateTime(d: Date | string | null | undefined, tz?: string): string {
  if (!d) return "—";
  return new Date(d).toLocaleString("es-ES", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: tz });
}

export function dateOnly(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
}

export function duration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1).replace(".", ",")} h`;
}

export function microsToMoney(micros: number | string | bigint, currency = "USD"): string {
  const v = Number(micros) / 1e6;
  return new Intl.NumberFormat("es-ES", { style: "currency", currency, minimumFractionDigits: v < 10 ? 2 : 0, maximumFractionDigits: 2 }).format(v);
}

export function percent(part: number, whole: number): string {
  if (!whole) return "—";
  return `${Math.round((part / whole) * 100)} %`;
}

export const STAGE_LABEL: Record<string, string> = {
  new: "Nuevo",
  interested: "Interesado",
  awaiting_reply: "Pendiente de respuesta",
  high_intent: "Alta intención",
  negotiating: "Negociando",
  pending_payment: "Pendiente de pago",
  won: "Venta completada",
  recurring: "Recurrente",
  lost: "Perdido",
};
