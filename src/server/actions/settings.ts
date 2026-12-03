"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import Stripe from "stripe";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { db } from "@/lib/db";
import { encrypt, hint, randomToken, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { audit } from "@/server/audit";
import { createApiKey } from "@/server/api-keys";
import { bool, eurToCents, num, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();
const RANK = { owner: 5, admin: 4, manager: 3, agent: 2, viewer: 1 } as const;

export async function saveGeneral(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const tz = str(fd, "timezone");
    try {
      new Intl.DateTimeFormat("es-ES", { timeZone: tz });
    } catch {
      throw new UserError("Zona horaria no válida.");
    }
    const v = {
      name: z.string().min(2).max(100).parse(str(fd, "name")),
      legal_name: optStr(fd, "legal_name"),
      tax_id: optStr(fd, "tax_id"),
      address: optStr(fd, "address"),
      store_address: optStr(fd, "store_address"),
      store_hours_text: optStr(fd, "store_hours_text"),
      currency: z.enum(["EUR", "USD", "GBP", "MXN", "COP", "ARS", "CLP", "PEN"]).parse(str(fd, "currency")),
      retention_days: z.number().int().min(30, "Mínimo 30 días").max(3650).parse(num(fd, "retention_days")),
    };
    await db()`update organizations set name = ${v.name}, legal_name = ${v.legal_name}, tax_id = ${v.tax_id}, address = ${v.address},
      store_address = ${v.store_address}, store_hours_text = ${v.store_hours_text}, timezone = ${tz}, currency = ${v.currency},
      retention_days = ${v.retention_days}, require_2fa = ${bool(fd, "require_2fa")}, updated_at = now()
      where id = ${ctx.orgId}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "org.updated", entity: "organization", entityId: ctx.orgId, data: { require_2fa: bool(fd, "require_2fa"), retention_days: v.retention_days } });
    revalidatePath("/settings");
    return "Datos de la empresa guardados";
  });
}

export async function inviteMember(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const email = z.string().email("Correo no válido").parse(str(fd, "email").toLowerCase());
    const role = z.enum(["admin", "manager", "agent", "viewer"]).parse(str(fd, "role"));
    if (role === "admin" && ctx.role !== "owner") throw new UserError("Sólo el propietario puede invitar administradores.");
    const sql = db();
    const [already] = await sql`select 1 from memberships m join profiles p on p.user_id = m.user_id where m.org_id = ${ctx.orgId} and lower(p.email) = ${email} and m.active`;
    if (already) throw new UserError("Esa persona ya forma parte del equipo.");
    const token = randomToken(24);
    await sql`delete from invitations where org_id = ${ctx.orgId} and lower(email) = ${email} and accepted_at is null`;
    await sql`insert into invitations(org_id, email, role, token_hash, invited_by, expires_at) values (${ctx.orgId}, ${email}, ${role}, ${sha256(token)}, ${ctx.user.id}, now() + interval '7 days')`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "member.invited", entity: "invitation", data: { email, role } });
    revalidatePath("/settings/team");
    return { message: "Invitación creada. Envía este enlace a la persona (caduca en 7 días; sólo se muestra ahora):", secret: `${env().APP_URL}/invite/${token}` };
  });
}

export async function revokeInvitation(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    await db()`delete from invitations where id = ${uuid.parse(str(fd, "id"))} and org_id = ${ctx.orgId} and accepted_at is null`;
    revalidatePath("/settings/team");
    return "Invitación anulada";
  });
}

export async function updateMember(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const sql = db();
    const userId = uuid.parse(str(fd, "user_id"));
    if (userId === ctx.user.id) throw new UserError("No puedes cambiar tu propio rol ni desactivarte.");
    const [m] = await sql`select role, active from memberships where org_id = ${ctx.orgId} and user_id = ${userId}`;
    if (!m) throw new UserError("Miembro no encontrado.");
    if (RANK[m.role as keyof typeof RANK] >= RANK[ctx.role]) throw new UserError("No puedes modificar a alguien con tu mismo rol o superior.");
    const op = str(fd, "op");
    if (op === "role") {
      const role = z.enum(["admin", "manager", "agent", "viewer"]).parse(str(fd, "role"));
      if (RANK[role] >= RANK[ctx.role]) throw new UserError("No puedes asignar un rol igual o superior al tuyo.");
      await sql`update memberships set role = ${role} where org_id = ${ctx.orgId} and user_id = ${userId}`;
    } else if (op === "deactivate" || op === "activate") {
      await sql`update memberships set active = ${op === "activate"} where org_id = ${ctx.orgId} and user_id = ${userId}`;
      if (op === "deactivate") await sql`update conversations set assigned_to = null where org_id = ${ctx.orgId} and assigned_to = ${userId}`;
    } else throw new UserError("Operación no válida.");
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: `member.${op}`, entity: "membership", entityId: userId, data: { role: str(fd, "role") || undefined } });
    revalidatePath("/settings/team");
    return op === "role" ? "Rol actualizado" : op === "deactivate" ? "Acceso retirado; sus conversaciones quedan sin asignar" : "Acceso restaurado";
  });
}

/** Verifica una credencial contra el proveedor antes de guardarla cifrada. */
async function verifyCredential(provider: string, data: Record<string, string>): Promise<string> {
  try {
    if (provider === "anthropic") {
      await new Anthropic({ apiKey: data.apiKey, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 1 });
      return "Clave de Anthropic verificada";
    }
    if (provider === "openai") {
      await new OpenAI({ apiKey: data.apiKey, maxRetries: 0, timeout: 15_000 }).models.list();
      return "Clave de OpenAI verificada";
    }
    if (provider === "stripe") {
      if (env().APP_ENV !== "production" && /^(sk|rk)_live_/.test(data.secretKey)) throw new UserError("Este entorno no es producción: usa una clave de pruebas de Stripe (sk_test_…).");
      const acc = await new Stripe(data.secretKey, { maxNetworkRetries: 0, timeout: 15_000 }).balance.retrieve();
      return `Stripe verificado (${acc.livemode ? "modo real" : "modo pruebas"})`;
    }
  } catch (e) {
    const status = (e as { status?: number; statusCode?: number }).status ?? (e as { statusCode?: number }).statusCode;
    if (status === 401 || status === 403) throw new UserError("El proveedor rechazó la clave (no válida o sin permisos).");
    throw new UserError(`No se pudo verificar con el proveedor: ${(e as Error).message}`);
  }
  return "Guardado";
}

export async function saveCredential(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const provider = z.enum(["anthropic", "openai", "stripe"]).parse(str(fd, "provider"));
    let data: Record<string, string>;
    if (provider === "stripe") {
      const secretKey = z.string().regex(/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/, "La clave secreta de Stripe empieza por sk_live_, sk_test_ o rk_").parse(str(fd, "secret"));
      const webhookSecret = optStr(fd, "webhook_secret");
      if (webhookSecret && !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret)) throw new UserError("El secreto de firma del webhook empieza por whsec_.");
      data = { secretKey, ...(webhookSecret ? { webhookSecret } : {}) };
    } else {
      const apiKey = z.string().min(20, "Clave demasiado corta").max(400).parse(str(fd, "secret"));
      data = { apiKey };
    }
    const msg = await verifyCredential(provider, data);
    const secretForHint = provider === "stripe" ? data.secretKey : data.apiKey;
    await db()`insert into integration_credentials(org_id, provider, data_enc, hint, updated_by) values (${ctx.orgId}, ${provider}, ${encrypt(JSON.stringify(data))}, ${hint(secretForHint)}, ${ctx.user.id})
      on conflict (org_id, provider) do update set data_enc = excluded.data_enc, hint = excluded.hint, updated_by = excluded.updated_by, updated_at = now()`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "credential.saved", entity: "integration", entityId: provider });
    revalidatePath("/settings/integrations");
    return `${msg}. Guardada cifrada (AES-256-GCM); no se volverá a mostrar.`;
  });
}

export async function deleteCredential(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const provider = z.enum(["anthropic", "openai", "stripe"]).parse(str(fd, "provider"));
    await db()`delete from integration_credentials where org_id = ${ctx.orgId} and provider = ${provider}`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "credential.deleted", entity: "integration", entityId: provider });
    revalidatePath("/settings/integrations");
    return "Credencial eliminada";
  });
}

export async function apiKeyOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    if (str(fd, "op") === "create") {
      const name = z.string().min(2, "Ponle un nombre").max(60).parse(str(fd, "name"));
      const key = await createApiKey(ctx.orgId, name, ctx.user.id);
      await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "api_key.created", entity: "api_key", data: { name } });
      revalidatePath("/settings/integrations");
      return { message: "Clave creada. Cópiala ahora: no se volverá a mostrar.", secret: key };
    }
    await db()`update api_keys set revoked_at = now() where id = ${uuid.parse(str(fd, "id"))} and org_id = ${ctx.orgId} and revoked_at is null`;
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "api_key.revoked", entity: "api_key", entityId: str(fd, "id") });
    revalidatePath("/settings/integrations");
    return "Clave revocada";
  });
}
