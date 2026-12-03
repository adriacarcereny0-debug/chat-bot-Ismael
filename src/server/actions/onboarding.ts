"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { slugify } from "@/lib/text";
import { sha256 } from "@/lib/crypto";
import { currentUser } from "@/server/auth";
import { audit } from "@/server/audit";
import type { ActionState } from "./types";

const TZ = ["Europe/Madrid", "Atlantic/Canary", "Europe/Lisbon", "Europe/Paris", "Europe/London", "America/Mexico_City", "America/Bogota", "America/Argentina/Buenos_Aires", "America/Santiago", "America/Lima"];

export async function createOrganization(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await currentUser();
  if (!user) return { ok: false, error: "Sesión caducada." };
  const parsed = z
    .object({ name: z.string().trim().min(2).max(80), timezone: z.enum(TZ as [string, ...string[]]), currency: z.enum(["EUR", "USD", "MXN", "COP", "ARS", "CLP", "PEN", "GBP"]) })
    .safeParse({ name: fd.get("name"), timezone: fd.get("timezone"), currency: fd.get("currency") });
  if (!parsed.success) return { ok: false, error: "Revisa el nombre de la tienda." };
  const sql = db();
  const [{ n }] = await sql`select count(*)::int n from memberships where user_id = ${user.id} and role = 'owner'`;
  if (n >= 5) return { ok: false, error: "Has alcanzado el máximo de empresas por usuario." };
  let slug = slugify(parsed.data.name).slice(0, 40) || "tienda";
  if ((await sql`select 1 from organizations where slug = ${slug}`).length) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
  await sql`insert into profiles(user_id, email) values (${user.id}, ${user.email}) on conflict (user_id) do update set email = excluded.email`;
  const [{ id }] = await sql`select public.create_organization(${parsed.data.name}, ${slug}, ${user.id}) as id`;
  await sql`update organizations set timezone = ${parsed.data.timezone}, currency = ${parsed.data.currency} where id = ${id}`;
  await audit({ orgId: id, actorType: "user", actorId: user.id, action: "organization.created" });
  (await cookies()).set("mb_org", id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/settings/whatsapp?welcome=1");
}

export async function acceptInvitation(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await currentUser();
  if (!user) return { ok: false, error: "Inicia sesión para aceptar la invitación." };
  const token = String(fd.get("token") ?? "");
  const sql = db();
  const [inv] = await sql`select * from invitations where token_hash = ${sha256(token)} and accepted_at is null and expires_at > now()`;
  if (!inv) return { ok: false, error: "La invitación no existe o ha caducado." };
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) return { ok: false, error: `Esta invitación es para ${inv.email}. Entra con esa cuenta.` };
  await sql.begin(async (tx) => {
    await tx`insert into profiles(user_id, email) values (${user.id}, ${user.email}) on conflict (user_id) do nothing`;
    await tx`insert into memberships(org_id, user_id, role) values (${inv.org_id}, ${user.id}, ${inv.role})
      on conflict (org_id, user_id) do update set role = excluded.role, active = true`;
    await tx`update invitations set accepted_at = now() where id = ${inv.id}`;
  });
  await audit({ orgId: inv.org_id, actorType: "user", actorId: user.id, action: "invitation.accepted", data: { role: inv.role } });
  (await cookies()).set("mb_org", inv.org_id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/");
}
