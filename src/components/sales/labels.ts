export const QUOTE_STATUS: Record<string, { label: string; tone: "neutral" | "accent" | "warn" | "danger" | "info" }> = {
  draft: { label: "Borrador", tone: "neutral" },
  sent: { label: "Enviado", tone: "info" },
  accepted: { label: "Aceptado", tone: "accent" },
  expired: { label: "Caducado", tone: "neutral" },
  cancelled: { label: "Anulado", tone: "neutral" },
  pending_approval: { label: "Requiere aprobación", tone: "warn" },
};
export const ORDER_TONE: Record<string, "neutral" | "accent" | "warn" | "danger" | "info"> = {
  pending_confirmation: "warn",
  pending_payment: "warn",
  paid: "accent",
  confirmed: "info",
  preparing: "info",
  shipped: "info",
  delivered: "accent",
  cancelled: "neutral",
  returned: "danger",
};
export const PAYMENT_STATUS: Record<string, string> = {
  unpaid: "Sin pagar",
  pending: "Pago pendiente",
  paid: "Pagado",
  refunded: "Reembolsado",
  partially_refunded: "Reembolso parcial",
  failed: "Pago fallido",
};
export const RETURN_STATUS: Record<string, string> = {
  requested: "Solicitada",
  approved: "Aprobada",
  rejected: "Rechazada",
  received: "Recibida",
  refunded: "Reembolsada",
};
export const DELIVERY_TYPE: Record<string, string> = { street: "A pie de calle", upstairs: "Subida a domicilio", pickup: "Recogida en tienda" };
export const PROVIDER: Record<string, string> = { stripe: "Stripe", manual: "Manual", transfer: "Transferencia", cash: "Efectivo" };
export function customerName(c: { name?: string | null; profile_name?: string | null; wa_id?: string | null }) {
  return c.name || c.profile_name || (c.wa_id ? `+${c.wa_id}` : "Cliente");
}
