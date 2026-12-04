"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { salesEnabled } from "@/lib/env";
import { audit } from "@/server/audit";
import { resetSandbox, simulateInbound } from "@/server/simulator";
import { RetryLater } from "@/server/errors";
import { runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

export async function simulatorSend(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const text = z.string().trim().min(1, "Escribe un mensaje").max(1000).parse(str(fd, "text"));
    try {
      const r = await simulateInbound(ctx.orgId, text);
      revalidatePath("/setup");
      const notes: Record<string, string> = {
        ai_disabled: "La IA está detenida (parada de emergencia): la conversación pasaría al equipo.",
        budget_exceeded: "Límite de gasto alcanzado: la conversación pasaría al equipo.",
        manual: "La conversación de prueba está en manual (pasó al equipo). Reiníciala para seguir probando.",
      };
      return notes[r.status] ?? (r.status.startsWith("handoff:") ? "El asistente ha pasado la conversación al equipo (así se vería con un cliente real)." : "Respuesta simulada");
    } catch (e) {
      if (e instanceof RetryLater) throw new UserError("El asistente sigue procesando el mensaje anterior. Espera unos segundos.");
      throw e;
    }
  });
}

export async function simulatorReset(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    await resetSandbox(ctx.orgId);
    revalidatePath("/setup");
    return "Conversación de prueba reiniciada";
  });
}

/** Último paso: salir del modo prueba. Exige lo mínimo para atender bien a un cliente real. */
export async function activateAutoReplies(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const sql = db();
    const [r] = await sql`select o.ai_enabled,
        (select count(*)::int from whatsapp_accounts w where w.org_id = o.id and w.status = 'connected') as wa,
        (select count(*)::int from products p where p.org_id = o.id and p.active) as products,
        (select count(*)::int from shipping_zones z where z.org_id = o.id) as zones
      from organizations o where o.id = ${ctx.orgId}`;
    const missing = [r.wa ? null : "conectar WhatsApp", r.products ? null : "importar productos", r.zones || !salesEnabled() ? null : "configurar el transporte"].filter(Boolean);
    if (missing.length) throw new UserError(`Antes de activar falta: ${missing.join(", ")}.`);
    if (!r.ai_enabled) throw new UserError("La IA está detenida por la parada de emergencia. Reactívala en Ajustes → Seguridad comercial.");
    await sql`update organizations set test_mode = false, onboarding = onboarding || '{"activated": true}'::jsonb, updated_at = now() where id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "org.test_mode_off", entity: "organization", entityId: ctx.orgId, data: { from: "setup" } });
    revalidatePath("/", "layout");
    return "¡Listo! El asistente ya responde a tus clientes. Puedes pararlo en cualquier momento con «Parada de emergencia».";
  });
}
