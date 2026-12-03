"use server";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { notify } from "@/server/notifications";
import { bool, eurToCents, list, runAction, UserError } from "./run";
import type { ActionState } from "./types";

/**
 * Parada de emergencia de la empresa. Cualquier responsable (manager o superior) puede
 * pararla; reanudarla exige administrador. La puerta de envío cancela además cualquier
 * mensaje automático que ya estuviera en cola o en reintento.
 */
export async function emergencyStop(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const cancelled = await sql.begin(async (tx) => {
      await tx`update organizations set ai_enabled = false, ai_disabled_at = now(), ai_disabled_by = ${ctx.user.id}, updated_at = now() where id = ${ctx.orgId}`;
      return tx`update messages set status = 'cancelled', error = 'Parada de emergencia activada'
        where org_id = ${ctx.orgId} and direction = 'out' and status = 'queued' and sender in ('ai', 'automation') returning id`;
    });
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "ai.emergency_stop", entity: "organization", entityId: ctx.orgId, data: { cancelled: cancelled.length } });
    await notify({ orgId: ctx.orgId, kind: "ai_disabled", priority: "urgent", title: "IA detenida (parada de emergencia)", body: `Activada por ${ctx.user.email}. Las conversaciones nuevas pasan al equipo.`, link: "/settings" });
    revalidatePath("/", "layout");
    return `IA detenida. ${cancelled.length} mensaje(s) automático(s) en cola cancelado(s).`;
  });
}

export async function resumeAi(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const sql = db();
    const [plat] = await sql`select value from platform_flags where key = 'ai_enabled'`;
    await sql`update organizations set ai_enabled = true, ai_disabled_at = null, ai_disabled_by = null, updated_at = now() where id = ${ctx.orgId}`;
    let returned = 0;
    if (bool(fd, "return_conversations")) {
      const r = await sql`update conversations set mode = 'auto', handoff_reason = null, priority = 'normal', updated_at = now()
        where org_id = ${ctx.orgId} and status = 'open' and mode = 'manual' and handoff_reason = 'ai_disabled' returning id`;
      returned = r.length;
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "ai.resumed", entity: "organization", entityId: ctx.orgId, data: { returned } });
    revalidatePath("/", "layout");
    const platformOff = plat && plat.value === false;
    return `IA reactivada${returned ? `; ${returned} conversación(es) devuelta(s) al asistente` : ""}.${platformOff ? " Atención: la plataforma tiene una parada global activa." : ""}`;
  });
}

/** Modo prueba: la IA funciona pero sólo se envía de verdad a los números autorizados. */
export async function saveTestMode(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const numbers = list(fd, "test_numbers").map((n) => n.replace(/[^\d]/g, ""));
    for (const n of numbers) if (!/^\d{8,15}$/.test(n)) throw new UserError(`Número no válido: ${n || "(vacío)"}. Usa formato internacional, p. ej. 34600111222.`);
    const enabled = bool(fd, "test_mode");
    await db()`update organizations set test_mode = ${enabled}, test_numbers = ${[...new Set(numbers)]}, updated_at = now() where id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: enabled ? "org.test_mode_on" : "org.test_mode_off", entity: "organization", entityId: ctx.orgId, data: { numbers: numbers.length } });
    revalidatePath("/", "layout");
    return enabled ? "Modo prueba activo: sólo se envía a los números de prueba" : "Respuestas reales activadas: el asistente atenderá a tus clientes";
  });
}


/** Límites de gasto de IA (USD, que es como facturan los proveedores). */
export async function saveBudgets(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const monthly = eurToCents(fd, "ai_monthly_budget");
    const daily = eurToCents(fd, "ai_daily_budget");
    if (monthly == null || daily == null || monthly < 0 || daily < 0 || monthly > 10_000_000) throw new UserError("Indica importes válidos (0 o más).");
    if (daily > monthly) throw new UserError("El límite diario no puede superar al mensual.");
    await db()`update organizations set ai_monthly_budget_cents = ${monthly}, ai_daily_budget_cents = ${daily}, updated_at = now() where id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "org.ai_budgets", entity: "organization", entityId: ctx.orgId, data: { monthly, daily } });
    revalidatePath("/settings/safety");
    return "Límites de gasto guardados";
  });
}
