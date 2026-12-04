"use server";
import { z } from "zod";
import { renderSVG } from "uqr";
import { logger } from "@/lib/logger";
import { currentUser } from "@/server/auth";
import {
  allowAttempt,
  beginTotpEnrollment,
  checkCredentials,
  checkTotp,
  confirmTotpEnrollment,
  createUser,
  disableTotp,
  pendingTotp,
  elevateSession,
  passwordProblem,
  readSession,
  startSession,
} from "@/server/session";

export type AuthState = { error?: string; redirect?: string; done?: boolean; email?: string };

const safeNext = (v: FormDataEntryValue | null, fallback = "/") => {
  const s = String(v ?? "");
  return s.startsWith("/") && !s.startsWith("//") ? s : fallback;
};
const email = z.string().trim().toLowerCase().email("Email no válido").max(254);

export async function signIn(_: AuthState, fd: FormData): Promise<AuthState> {
  try {
    const typed = String(fd.get("email") ?? "").slice(0, 254);
    const parsed = email.safeParse(typed);
    const password = String(fd.get("password") ?? "");
    if (!parsed.success || !password) return { error: "Escribe tu email y tu contraseña.", email: typed };
    if (!(await allowAttempt())) return { error: "Demasiados intentos desde esta conexión. Espera unos minutos.", email: typed };
    const r = await checkCredentials(parsed.data, password);
    if (!r.ok) return { error: r.error, email: typed };
    await startSession(r.userId, "aal1");
    const next = safeNext(fd.get("next"));
    return { redirect: r.needsMfa ? `/login/mfa?next=${encodeURIComponent(next)}` : next };
  } catch (e) {
    logger.error({ err: e }, "Error al iniciar sesión");
    return { error: "No se pudo iniciar sesión. Inténtalo de nuevo." };
  }
}

export async function signUp(_: AuthState, fd: FormData): Promise<AuthState> {
  try {
    const typed = String(fd.get("email") ?? "").slice(0, 254);
    const parsed = email.safeParse(typed);
    if (!parsed.success) return { error: "Email no válido.", email: typed };
    const password = String(fd.get("password") ?? "");
    const problem = passwordProblem(password);
    if (problem) return { error: problem, email: typed };
    if (!(await allowAttempt())) return { error: "Demasiados intentos desde esta conexión. Espera unos minutos.", email: typed };
    const r = await createUser(parsed.data, password);
    if ("error" in r) return { error: r.error, email: typed };
    await startSession(r.id, "aal1");
    return { redirect: safeNext(fd.get("next"), "/onboarding") };
  } catch (e) {
    logger.error({ err: e }, "Error al crear la cuenta");
    return { error: "No se pudo crear la cuenta. Inténtalo de nuevo." };
  }
}

/** Segundo paso del inicio de sesión. */
export async function verifyMfa(_: AuthState, fd: FormData): Promise<AuthState> {
  const s = await readSession();
  if (!s) return { redirect: "/login" };
  if (!(await allowAttempt())) return { error: "Demasiados intentos. Espera unos minutos." };
  if (!(await checkTotp(s.user_id, String(fd.get("code") ?? "")))) return { error: "Código incorrecto o caducado." };
  await elevateSession(s.sid);
  return { redirect: safeNext(fd.get("next")) };
}

const qrDataUrl = (uri: string) => `data:image/svg+xml;base64,${Buffer.from(renderSVG(uri)).toString("base64")}`;

export type EnrollState = AuthState & { qr?: string; secret?: string };

export async function mfaEnroll(_: EnrollState, fd: FormData): Promise<EnrollState> {
  const u = await currentUser();
  const s = await readSession();
  if (!u || !s) return { error: "Sesión caducada. Vuelve a entrar." };
  const op = String(fd.get("op") ?? "");
  if (op === "start") {
    if (u.hasMfa) return { error: "Ya tienes la verificación en dos pasos activada." };
    const { secret, uri } = await beginTotpEnrollment(u.id, u.email);
    return { qr: qrDataUrl(uri), secret };
  }
  if (op === "confirm") {
    if (u.hasMfa) return { done: true };
    if (!(await confirmTotpEnrollment(u.id, String(fd.get("code") ?? "")))) {
      const p = await pendingTotp(u.id, u.email);
      return { error: "Código incorrecto. Revisa la hora del móvil y prueba con el siguiente código.", ...(p ? { qr: qrDataUrl(p.uri), secret: p.secret } : {}) };
    }
    await elevateSession(s.sid);
    return { done: true };
  }
  if (op === "disable") {
    // Para desactivar hace falta un código válido: una sesión robada no basta
    if (!u.hasMfa) return {};
    if (!(await checkTotp(u.id, String(fd.get("code") ?? "")))) return { error: "Código incorrecto." };
    await disableTotp(u.id);
    return { done: true };
  }
  return { error: "Operación no válida." };
}
