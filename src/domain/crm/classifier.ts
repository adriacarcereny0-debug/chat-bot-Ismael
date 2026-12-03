/**
 * Clasificación automática del embudo comercial. Determinista y auditable:
 * combina señales recogidas por el backend (no opiniones libres de la IA).
 */
export type Stage = "new" | "interested" | "awaiting_reply" | "high_intent" | "negotiating" | "pending_payment" | "won" | "recurring" | "lost";

export const STAGES: { id: Stage; label: string }[] = [
  { id: "new", label: "Nuevo cliente" },
  { id: "interested", label: "Interesado" },
  { id: "awaiting_reply", label: "Pendiente de respuesta" },
  { id: "high_intent", label: "Alta intención" },
  { id: "negotiating", label: "En negociación" },
  { id: "pending_payment", label: "Pendiente de pago" },
  { id: "won", label: "Venta completada" },
  { id: "recurring", label: "Cliente recurrente" },
  { id: "lost", label: "Venta perdida" },
];

export interface StageSignals {
  inboundCount: number;
  productsViewed: number;
  askedPriceOrStock: boolean;
  askedShippingOrDelivery: boolean;
  providedPostalCodeOrAddress: boolean;
  requestedDiscount: boolean;
  quoteSent: boolean;
  orderPendingPayment: boolean;
  paidOrders: number;
  hoursSinceLastInbound: number | null;
  lastMessageFromBusiness: boolean;
  explicitlyNotInterested: boolean;
}

const ORDER: Stage[] = ["new", "interested", "awaiting_reply", "high_intent", "negotiating", "pending_payment", "won", "recurring"];

export function intentScore(s: StageSignals): number {
  let score = 0;
  if (s.inboundCount > 0) score += 10;
  score += Math.min(20, s.productsViewed * 5);
  if (s.askedPriceOrStock) score += 15;
  if (s.askedShippingOrDelivery) score += 15;
  if (s.providedPostalCodeOrAddress) score += 15;
  if (s.requestedDiscount) score += 10;
  if (s.quoteSent) score += 10;
  if (s.orderPendingPayment) score += 15;
  if (s.paidOrders > 0) score = 100;
  if (s.explicitlyNotInterested) score = Math.min(score, 5);
  return Math.max(0, Math.min(100, score));
}

export function classifyStage(current: Stage, s: StageSignals): Stage {
  if (s.paidOrders > 1) return "recurring";
  if (s.paidOrders === 1 && !s.orderPendingPayment) return current === "recurring" ? "recurring" : "won";
  if (s.orderPendingPayment) return "pending_payment";
  if (s.explicitlyNotInterested) return "lost";
  let next: Stage = "new";
  if (s.inboundCount > 0 && (s.productsViewed > 0 || s.askedPriceOrStock)) next = "interested";
  if (intentScore(s) >= 55 || s.providedPostalCodeOrAddress || s.quoteSent) next = "high_intent";
  if (s.requestedDiscount) next = "negotiating";
  // Esperando al cliente: le respondimos y lleva > 24 h sin contestar
  if (s.lastMessageFromBusiness && (s.hoursSinceLastInbound ?? 0) > 24 && ["interested", "high_intent", "negotiating"].includes(next)) {
    next = "awaiting_reply";
  }
  if (s.lastMessageFromBusiness && (s.hoursSinceLastInbound ?? 0) > 24 * 21 && next !== "new") return "lost";
  // No retrocede salvo a "pendiente de respuesta"; "perdida" se reabre si vuelve a escribir
  if (current === "lost" && (s.hoursSinceLastInbound ?? 999) < 1) return next === "new" ? "interested" : next;
  if (next === "awaiting_reply") return next;
  const ci = ORDER.indexOf(current);
  const ni = ORDER.indexOf(next);
  if (current === "awaiting_reply") return ni >= ORDER.indexOf("interested") ? next : "interested";
  return ni >= ci || ci === -1 ? next : current;
}
