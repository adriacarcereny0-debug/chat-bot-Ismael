import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { supabaseServer } from "@/lib/supabase/server";
import { devBypassEmail } from "@/lib/supabase/config";

export type Role = "owner" | "admin" | "manager" | "agent" | "viewer";
const RANK: Record<Role, number> = { viewer: 0, agent: 1, manager: 2, admin: 3, owner: 4 };

export interface SessionUser {
  id: string;
  email: string;
  aal: "aal1" | "aal2";
  hasMfa: boolean;
  dev: boolean;
}

export interface OrgContext {
  user: SessionUser;
  orgId: string;
  role: Role;
  org: { id: string; name: string; slug: string; currency: string; timezone: string; require_2fa: boolean; status: string };
  orgs: { id: string; name: string; role: Role }[];
  isPlatformAdmin: boolean;
}

export class AuthError extends Error {
  constructor(message = "No autorizado") {
    super(message);
    this.name = "AuthError";
  }
}

export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const dev = devBypassEmail();
  const sb = await supabaseServer();
  if (sb) {
    const { data } = await sb.auth.getUser();
    if (data.user) {
      const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      const { data: factors } = await sb.auth.mfa.listFactors();
      return {
        id: data.user.id,
        email: data.user.email ?? "",
        aal: (aal?.currentLevel as "aal1" | "aal2") ?? "aal1",
        hasMfa: (factors?.totp ?? []).some((f) => f.status === "verified"),
        dev: false,
      };
    }
  }
  if (dev) {
    const sql = db();
    let [u] = await sql`select id, email from auth.users where email = ${dev}`.catch(() => []);
    if (!u) [u] = await sql`insert into auth.users(id, email) values (gen_random_uuid(), ${dev}) returning id, email`;
    return { id: u.id, email: u.email, aal: "aal2", hasMfa: true, dev: true };
  }
  return null;
});

export const orgContext = cache(async (): Promise<OrgContext | null> => {
  const user = await currentUser();
  if (!user) return null;
  const sql = db();
  const orgs = (await sql`select o.id, o.name, m.role from memberships m join organizations o on o.id = m.org_id
    where m.user_id = ${user.id} and m.active and o.status <> 'cancelled' order by o.created_at`) as unknown as { id: string; name: string; role: Role }[];
  const [pa] = await sql`select 1 from platform_admins where user_id = ${user.id}`;
  if (!orgs.length) return null;
  const wanted = (await cookies()).get("mb_org")?.value;
  const chosen = orgs.find((o) => o.id === wanted) ?? orgs[0];
  const [org] = await sql`select id, name, slug, currency, timezone, require_2fa, status from organizations where id = ${chosen.id}`;
  return { user, orgId: chosen.id, role: chosen.role, org: org as OrgContext["org"], orgs, isPlatformAdmin: !!pa };
});

/** Para páginas: redirige si falta sesión, empresa, 2FA o rol. */
export async function requirePage(min: Role = "viewer"): Promise<OrgContext> {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (user.hasMfa && user.aal !== "aal2") redirect("/login/mfa");
  const ctx = await orgContext();
  if (!ctx) redirect("/onboarding");
  if (ctx.org.require_2fa && !user.hasMfa) {
    const path = (await headers()).get("x-mb-path") ?? "";
    if (!path.startsWith("/settings/security")) redirect("/settings/security?enroll=required");
  }
  if (RANK[ctx.role] < RANK[min]) redirect("/?denied=1");
  return ctx;
}

/** Para acciones de servidor y rutas: lanza error en lugar de redirigir. */
export async function requireAction(min: Role = "agent"): Promise<OrgContext> {
  const user = await currentUser();
  if (!user) throw new AuthError("Sesión caducada. Vuelve a iniciar sesión.");
  if (user.hasMfa && user.aal !== "aal2") throw new AuthError("Verificación en dos pasos pendiente.");
  const ctx = await orgContext();
  if (!ctx) throw new AuthError("Sin empresa asociada.");
  if (ctx.org.require_2fa && !user.hasMfa) throw new AuthError("Tu empresa exige verificación en dos pasos.");
  if (RANK[ctx.role] < RANK[min]) throw new AuthError("No tienes permisos para esta acción.");
  if (ctx.org.status !== "active" && min !== "viewer") throw new AuthError("La cuenta de la empresa está suspendida.");
  return ctx;
}

export async function requirePlatformAdmin(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) redirect("/login");
  const [pa] = await db()`select 1 from platform_admins where user_id = ${user.id}`;
  if (!pa) redirect("/");
  if (!user.dev && user.aal !== "aal2") redirect("/settings/security?enroll=required");
  return user;
}

export function can(ctx: Pick<OrgContext, "role">, min: Role) {
  return RANK[ctx.role] >= RANK[min];
}

export async function clientIp(): Promise<string | null> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0].trim() ?? h.get("x-real-ip");
}
