"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { DEFAULT_AUTOMATIONS } from "@/domain/automations/engine";
import { optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora no válida");
const STAGES = ["new", "interested", "awaiting_reply", "high_intent", "negotiating", "pending_payment", "won", "recurring", "lost"] as const;

const condition = z.discriminatedUnion("field", [
  z.object({ field: z.literal("customer.stage"), op: z.enum(["in", "not_in"]), value: z.array(z.enum(STAGES)).min(1, "Elige al menos una etapa") }),
  z.object({ field: z.literal("customer.tags"), op: z.enum(["contains"]), value: z.string().min(1).max(40) }),
  z.object({ field: z.literal("customer.intent_score"), op: z.enum(["gte", "lte"]), value: z.number().int().min(0).max(100) }),
  z.object({ field: z.literal("customer.marketing_opt_in"), op: z.literal("eq"), value: z.boolean() }),
  z.object({ field: z.literal("conversation.mode"), op: z.enum(["eq", "neq"]), value: z.enum(["auto", "copilot", "manual"]) }),
  z.object({ field: z.enum(["order.total_cents", "quote.total_cents"]), op: z.enum(["gte", "lte"]), value: z.number().int().min(0) }),
]);

const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send_message"), text: z.string().min(2, "El mensaje está vacío").max(1000) }),
  z.object({ type: z.literal("send_template"), name: z.string().min(1, "Elige una plantilla"), language: z.string().min(2), body_params: z.array(z.string().max(200)).max(10).optional() }),
  z.object({ type: z.literal("set_stage"), value: z.enum(STAGES) }),
  z.object({ type: z.literal("add_tag"), value: z.string().min(1).max(40) }),
  z.object({ type: z.literal("notify_team"), text: z.string().max(300).optional() }),
  z.object({ type: z.literal("assign_to"), user_id: z.string().uuid("Elige a quién asignar") }),
]);

const automation = z.object({
  name: z.string().min(2, "Ponle nombre").max(100),
  description: z.string().max(500).default(""),
  enabled: z.boolean(),
  trigger: z.object({ event: z.enum(["no_reply", "quote_pending", "payment_pending", "reservation_expiring", "back_in_stock", "post_sale"]), delay_hours: z.number().int().min(0).max(24 * 60) }),
  conditions: z.array(condition).max(10),
  actions: z.array(action).min(1, "Añade al menos una acción").max(8),
  quiet_hours: z.object({ start: HHMM, end: HHMM }).nullable(),
  max_runs_per_customer: z.number().int().min(1).max(20),
  cooldown_hours: z.number().int().min(1).max(24 * 90),
  requires_marketing_consent: z.boolean(),
});

export async function saveAutomation(_: ActionState, fd: FormData): Promise<ActionState> {
  let created: string | null = null;
  const res = await runAction("manager", async (ctx) => {
    let raw: unknown;
    try {
      raw = JSON.parse(str(fd, "payload"));
    } catch {
      throw new UserError("Datos del editor no válidos.");
    }
    const a = automation.parse(raw);
    const sql = db();
    const sends = a.actions.filter((x) => x.type === "send_message" || x.type === "send_template");
    if (sends.length > 1) throw new UserError("Sólo un mensaje por automatización, para no saturar al cliente.");
    if (a.trigger.event === "post_sale" && sends.length && !a.requires_marketing_consent && a.actions.some((x) => x.type === "send_template")) {
      // La posventa con plantilla de marketing exige consentimiento; lo forzamos.
      a.requires_marketing_consent = true;
    }
    for (const t of a.actions.filter((x) => x.type === "send_template")) {
      const [tpl] = await sql`select status, category from message_templates where org_id = ${ctx.orgId} and name = ${t.name} and language = ${t.language}`;
      if (!tpl) throw new UserError(`La plantilla «${t.name}» (${t.language}) no existe. Sincroniza las plantillas en Ajustes → WhatsApp.`);
      if (tpl.category === "MARKETING") a.requires_marketing_consent = true;
      if (a.enabled && tpl.status !== "APPROVED") throw new UserError(`La plantilla «${t.name}» no está aprobada por Meta (${tpl.status}). Guárdala desactivada hasta que se apruebe.`);
    }
    for (const t of a.actions.filter((x) => x.type === "assign_to")) {
      const [m] = await sql`select 1 from memberships where org_id = ${ctx.orgId} and user_id = ${t.user_id} and active`;
      if (!m) throw new UserError("La persona asignada no pertenece al equipo.");
    }
    const id = optStr(fd, "id");
    const j = (v: unknown) => sql.json(v as never);
    if (id) {
      const r = await sql`update automations set name = ${a.name}, description = ${a.description}, enabled = ${a.enabled}, trigger = ${j(a.trigger)},
        conditions = ${j(a.conditions)}, actions = ${j(a.actions)}, quiet_hours = ${j(a.quiet_hours)}, max_runs_per_customer = ${a.max_runs_per_customer},
        cooldown_hours = ${a.cooldown_hours}, requires_marketing_consent = ${a.requires_marketing_consent}, updated_at = now()
        where id = ${z.string().uuid().parse(id)} and org_id = ${ctx.orgId} returning id`;
      if (!r.length) throw new UserError("Automatización no encontrada.");
    } else {
      [{ id: created }] = await sql`insert into automations(org_id, name, description, enabled, trigger, conditions, actions, quiet_hours, max_runs_per_customer, cooldown_hours, requires_marketing_consent)
        values (${ctx.orgId}, ${a.name}, ${a.description}, ${a.enabled}, ${j(a.trigger)}, ${j(a.conditions)}, ${j(a.actions)}, ${j(a.quiet_hours)}, ${a.max_runs_per_customer}, ${a.cooldown_hours}, ${a.requires_marketing_consent}) returning id`;
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "automation.saved", entity: "automation", entityId: id ?? created ?? undefined, data: { name: a.name, enabled: a.enabled } });
    revalidatePath("/automations");
    return a.enabled ? "Guardada y activa" : "Guardada (desactivada)";
  });
  if (res.ok && created) redirect(`/automations/${created}`);
  return res;
}

export async function automationOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const op = str(fd, "op");
    if (op === "install_defaults") {
      let n = 0;
      for (const a of DEFAULT_AUTOMATIONS) {
        const [exists] = await sql`select 1 from automations where org_id = ${ctx.orgId} and name = ${a.name}`;
        if (exists) continue;
        await sql`insert into automations(org_id, name, enabled, trigger, conditions, actions, quiet_hours, max_runs_per_customer, cooldown_hours, requires_marketing_consent)
          values (${ctx.orgId}, ${a.name}, false, ${sql.json(a.trigger as never)}, ${sql.json(a.conditions as never)}, ${sql.json(a.actions as never)}, ${sql.json(a.quiet_hours as never)},
                  ${a.max_runs_per_customer}, ${a.cooldown_hours}, ${a.requires_marketing_consent})`;
        n++;
      }
      revalidatePath("/automations");
      return n ? `${n} automatizaciones añadidas (desactivadas). Revísalas antes de activarlas.` : "Ya estaban todas añadidas";
    }
    const id = z.string().uuid().parse(str(fd, "id"));
    if (op === "toggle") {
      const [a] = await sql`select enabled, actions from automations where id = ${id} and org_id = ${ctx.orgId}`;
      if (!a) throw new UserError("No encontrada.");
      if (!a.enabled) {
        for (const t of (a.actions as { type: string; name?: string; language?: string }[]).filter((x) => x.type === "send_template")) {
          const [tpl] = await sql`select status from message_templates where org_id = ${ctx.orgId} and name = ${t.name!} and language = ${t.language!}`;
          if (tpl?.status !== "APPROVED") throw new UserError(`No se puede activar: la plantilla «${t.name}» no está aprobada por Meta.`);
        }
      }
      await sql`update automations set enabled = not enabled, updated_at = now() where id = ${id}`;
      if (a.enabled) await sql`update automation_runs set status = 'cancelled', result = 'automatización desactivada' where automation_id = ${id} and status = 'scheduled'`;
      revalidatePath("/automations");
      return a.enabled ? "Desactivada; ejecuciones pendientes canceladas" : "Activada";
    }
    if (op === "delete") {
      await sql`delete from automations where id = ${id} and org_id = ${ctx.orgId}`;
      await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "automation.deleted", entity: "automation", entityId: id });
      redirect("/automations");
    }
    if (op === "cancel_run") {
      await sql`update automation_runs set status = 'cancelled', result = 'cancelada manualmente' where id = ${id} and org_id = ${ctx.orgId} and status = 'scheduled'`;
      revalidatePath("/automations");
      return "Ejecución cancelada";
    }
    throw new UserError("Operación no válida.");
  });
}
