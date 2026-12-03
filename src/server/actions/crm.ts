"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { removeObjects } from "@/lib/storage";
import { audit } from "@/server/audit";
import { clientIp } from "@/server/auth";
import { STAGES } from "@/domain/crm/classifier";
import { runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();

/** Movimiento manual en el Kanban: fija la etapa para que la clasificación automática no la cambie. */
export async function moveCustomerStage(customerId: string, stage: string): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    if (!STAGES.some((s) => s.id === stage)) throw new UserError("Etapa no válida.");
    const r = await db()`update customers set stage = ${stage}, stage_locked = true where id = ${uuid.parse(customerId)} and org_id = ${ctx.orgId} returning id`;
    if (!r.length) throw new UserError("Cliente no encontrado.");
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "customer.stage", entity: "customer", entityId: customerId, data: { stage } });
    revalidatePath("/crm");
    return "Etapa actualizada";
  });
}

export async function unlockStage(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    await db()`update customers set stage_locked = false where id = ${uuid.parse(str(fd, "customer_id"))} and org_id = ${ctx.orgId}`;
    revalidatePath(`/crm/${str(fd, "customer_id")}`);
    return "La etapa vuelve a calcularse automáticamente";
  });
}

export async function setConsent(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("agent", async (ctx) => {
    const id = uuid.parse(str(fd, "customer_id"));
    const granted = str(fd, "granted") === "true";
    const evidence = str(fd, "evidence").slice(0, 500);
    if (granted && evidence.length < 5) throw new UserError("Indica cómo obtuviste el consentimiento (p. ej. «lo pidió por WhatsApp el 3/12»).");
    const sql = db();
    const [c] = await sql`select id from customers where id = ${id} and org_id = ${ctx.orgId} and erased_at is null`;
    if (!c) throw new UserError("Cliente no encontrado.");
    await sql.begin(async (tx) => {
      await tx`update customers set marketing_opt_in = ${granted}, marketing_opt_in_at = case when ${granted} then now() else marketing_opt_in_at end,
        opted_out_at = case when ${granted} then null else now() end where id = ${id}`;
      await tx`insert into consents(org_id, customer_id, kind, granted, source, evidence) values (${ctx.orgId}, ${id}, 'marketing', ${granted}, 'agent', ${evidence || null})`;
      if (!granted) await tx`update automation_runs set status = 'cancelled', result = 'baja registrada por el equipo' where customer_id = ${id} and status = 'scheduled'`;
    });
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: granted ? "customer.opt_in" : "customer.opt_out", entity: "customer", entityId: id, ip: await clientIp() });
    revalidatePath(`/crm/${id}`);
    return granted ? "Consentimiento registrado" : "Baja registrada";
  });
}

/** Derecho de supresión (RGPD art. 17): anonimiza datos personales y borra archivos. Pedidos y facturas se conservan por obligación legal. */
export async function eraseCustomer(_: ActionState, fd: FormData): Promise<ActionState> {
  const res = await runAction("admin", async (ctx) => {
    const id = uuid.parse(str(fd, "customer_id"));
    if (str(fd, "confirm") !== "BORRAR") throw new UserError("Escribe BORRAR para confirmar.");
    const sql = db();
    const [c] = await sql`select id from customers where id = ${id} and org_id = ${ctx.orgId} and erased_at is null`;
    if (!c) throw new UserError("Cliente no encontrado o ya borrado.");
    const files = await sql`select m.media->>'storage_path' as p from messages m join conversations cv on cv.id = m.conversation_id
      where cv.customer_id = ${id} and m.media->>'storage_path' is not null and coalesce(m.media->>'bucket','chat-media') = 'chat-media'`;
    await removeObjects("chat-media", files.map((f) => f.p as string));
    await sql`select public.erase_customer(${ctx.orgId}, ${id})`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "customer.erased", entity: "customer", entityId: id, ip: await clientIp(), data: { files: files.length } });
  });
  if (res.ok) redirect("/crm?erased=1");
  return res;
}
