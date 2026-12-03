"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { audit } from "@/server/audit";
import { accountById, clientFor, type AccountRow } from "@/server/whatsapp-accounts";
import { syncAccountTemplates } from "@/server/maintenance";
import { WhatsAppApiError, WhatsAppClient, exchangeEmbeddedSignupCode } from "@/whatsapp/client";
import { bool, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";
import type { OrgContext } from "@/server/auth";

const digits = (label: string) => z.string().regex(/^\d{6,25}$/, `${label} no válido (sólo dígitos)`);

function metaError(e: unknown): never {
  if (e instanceof WhatsAppApiError) {
    if (e.authError) throw new UserError("Meta rechazó el token: caducado o sin permisos whatsapp_business_messaging / whatsapp_business_management.");
    throw new UserError(`Meta respondió: ${e.message}${e.code ? ` (código ${e.code})` : ""}`);
  }
  throw new UserError(`No se pudo contactar con Meta: ${(e as Error).message}`);
}

/** Verifica credenciales contra Graph, suscribe la app a la WABA y guarda el número. */
async function connectNumber(ctx: OrgContext, p: { wabaId: string; phoneNumberId: string; token: string; coexistence: boolean; pin?: string | null; via: string }): Promise<string> {
  const sql = db();
  const [other] = await sql`select org_id from whatsapp_accounts where phone_number_id = ${p.phoneNumberId}`;
  if (other && other.org_id !== ctx.orgId) throw new UserError("Ese número ya está conectado en otra empresa de la plataforma.");
  const client = new WhatsAppClient({ phoneNumberId: p.phoneNumberId, accessToken: p.token, wabaId: p.wabaId });
  let info;
  try {
    info = await client.getPhoneNumber();
    await client.subscribeApp();
    if (!p.coexistence && p.pin) await client.registerNumber(p.pin);
  } catch (e) {
    metaError(e);
  }
  const coexistence = p.coexistence || !!info.is_on_biz_app;
  const [acc] = await sql`insert into whatsapp_accounts(org_id, waba_id, phone_number_id, display_phone, verified_name, access_token_enc, coexistence, status, quality_rating, messaging_limit, connected_at, last_error)
    values (${ctx.orgId}, ${p.wabaId}, ${p.phoneNumberId}, ${info.display_phone_number}, ${info.verified_name}, ${encrypt(p.token)}, ${coexistence}, 'connected', ${info.quality_rating ?? null}, ${info.messaging_limit_tier ?? null}, now(), null)
    on conflict (phone_number_id) do update set waba_id = excluded.waba_id, display_phone = excluded.display_phone, verified_name = excluded.verified_name,
      access_token_enc = excluded.access_token_enc, coexistence = excluded.coexistence, status = 'connected', quality_rating = excluded.quality_rating,
      messaging_limit = excluded.messaging_limit, connected_at = now(), last_error = null, updated_at = now()
    returning *`;
  let extra = "";
  if (coexistence) {
    try {
      await client.requestSmbSync("smb_app_state_sync");
      await client.requestSmbSync("history");
      extra = " Sincronización de contactos e historial solicitada a la app de WhatsApp Business.";
    } catch (e) {
      extra = ` Aviso: no se pudo solicitar la sincronización de historial (${(e as Error).message}).`;
    }
  }
  try {
    const n = await syncAccountTemplates(acc as unknown as AccountRow);
    extra += ` ${n} plantillas sincronizadas.`;
  } catch {
    extra += " No se pudieron leer las plantillas (revisa permisos de gestión).";
  }
  await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "whatsapp.connected", entity: "whatsapp_account", entityId: acc.id, data: { phone: info.display_phone_number, coexistence, via: p.via } });
  revalidatePath("/settings/whatsapp");
  return `Número ${info.display_phone_number} conectado${coexistence ? " en coexistencia con la app" : ""}.${extra}`;
}

export async function connectManual(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) =>
    connectNumber(ctx, {
      wabaId: digits("ID de la cuenta de WhatsApp Business").parse(str(fd, "waba_id")),
      phoneNumberId: digits("ID del número").parse(str(fd, "phone_number_id")),
      token: z.string().min(40, "Token demasiado corto").max(1000).parse(str(fd, "token")),
      coexistence: bool(fd, "coexistence"),
      pin: optStr(fd, "pin") ? z.string().regex(/^\d{6}$/, "El PIN tiene 6 dígitos").parse(str(fd, "pin")) : null,
      via: "manual",
    }),
  );
}

/** Finaliza el registro insertado (Embedded Signup): intercambia el code por un token de negocio. */
export async function completeEmbeddedSignup(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    if (!env().META_APP_ID || !env().META_APP_SECRET) throw new UserError("La plataforma no tiene configurada la app de Meta (META_APP_ID / META_APP_SECRET).");
    const code = z.string().min(10).max(2000).parse(str(fd, "code"));
    let token: string;
    try {
      token = await exchangeEmbeddedSignupCode(code);
    } catch (e) {
      metaError(e);
    }
    return connectNumber(ctx, {
      wabaId: digits("WABA").parse(str(fd, "waba_id")),
      phoneNumberId: digits("Número").parse(str(fd, "phone_number_id")),
      token,
      coexistence: str(fd, "event") === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
      pin: optStr(fd, "pin"),
      via: "embedded_signup",
    });
  });
}

export async function whatsappOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("admin", async (ctx) => {
    const acc = await accountById(z.string().uuid().parse(str(fd, "id")));
    if (!acc || acc.org_id !== ctx.orgId) throw new UserError("Número no encontrado.");
    const sql = db();
    const op = str(fd, "op");
    if (op === "sync_templates") {
      try {
        const n = await syncAccountTemplates(acc);
        revalidatePath("/settings/whatsapp");
        return `${n} plantillas sincronizadas`;
      } catch (e) {
        metaError(e);
      }
    }
    if (op === "refresh") {
      try {
        const info = await clientFor(acc).getPhoneNumber();
        await sql`update whatsapp_accounts set display_phone = ${info.display_phone_number}, verified_name = ${info.verified_name}, quality_rating = ${info.quality_rating ?? null},
          messaging_limit = ${info.messaging_limit_tier ?? null}, status = case when status in ('error','pending') then 'connected' else status end, last_error = null, updated_at = now() where id = ${acc.id}`;
        revalidatePath("/settings/whatsapp");
        return `Estado actualizado · calidad ${info.quality_rating ?? "sin datos"}`;
      } catch (e) {
        await sql`update whatsapp_accounts set status = 'error', last_error = ${(e as Error).message} where id = ${acc.id}`;
        revalidatePath("/settings/whatsapp");
        metaError(e);
      }
    }
    if (op === "disconnect") {
      await sql`update whatsapp_accounts set status = 'disconnected', access_token_enc = ${encrypt("revoked")}, updated_at = now() where id = ${acc.id}`;
      await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "whatsapp.disconnected", entity: "whatsapp_account", entityId: acc.id });
      revalidatePath("/settings/whatsapp");
      return "Número desconectado. El token se ha eliminado; para volver a usarlo, conéctalo de nuevo.";
    }
    throw new UserError("Operación no válida.");
  });
}
