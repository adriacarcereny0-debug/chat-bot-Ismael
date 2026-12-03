"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePlatformAdmin } from "@/server/auth";
import { audit } from "@/server/audit";
import { UserError, str } from "./run";
import type { ActionState } from "./types";

async function guard<T>(fn: (userId: string) => Promise<T>): Promise<ActionState> {
  try {
    const u = await requirePlatformAdmin();
    const r = await fn(u.id);
    return { ok: true, message: typeof r === "string" ? r : "Guardado", at: Date.now() };
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e) throw e;
    if (e instanceof UserError || e instanceof z.ZodError) return { ok: false, error: e instanceof z.ZodError ? e.issues[0].message : e.message, at: Date.now() };
    return { ok: false, error: "No se pudo completar la operación.", at: Date.now() };
  }
}

export async function setOrgStatus(_: ActionState, fd: FormData): Promise<ActionState> {
  return guard(async (uid) => {
    const id = z.string().uuid().parse(str(fd, "org_id"));
    const status = z.enum(["active", "suspended"]).parse(str(fd, "status"));
    await db()`update organizations set status = ${status}, updated_at = now() where id = ${id}`;
    await audit({ orgId: id, actorType: "user", actorId: uid, action: `platform.org_${status}`, entity: "organization", entityId: id });
    revalidatePath("/admin");
    return status === "suspended" ? "Empresa suspendida: la IA y los envíos se detienen" : "Empresa reactivada";
  });
}

export async function setWaRates(_: ActionState, fd: FormData): Promise<ActionState> {
  return guard(async (uid) => {
    const id = z.string().uuid().parse(str(fd, "org_id"));
    const n = (k: string) => z.number().min(0).max(5).parse(Number(str(fd, k).replace(",", ".")));
    const rates = { currency: z.enum(["USD", "EUR"]).parse(str(fd, "currency")), marketing: n("marketing"), utility: n("utility"), authentication: n("authentication") };
    await db()`update organizations set wa_rates = ${db().json(rates as never)} where id = ${id}`;
    await audit({ orgId: id, actorType: "user", actorId: uid, action: "platform.wa_rates", entity: "organization", entityId: id, data: rates });
    revalidatePath("/admin");
    return "Tarifas actualizadas (se aplican a mensajes nuevos)";
  });
}
