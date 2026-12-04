import "server-only";
import { randomUUID, scrypt as scryptCb, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies, headers } from "next/headers";
import { generateSecret, generateURI, verify as verifyTotp } from "otplib";
import { db } from "@/lib/db";
import { decrypt, encrypt, randomToken, sha256 } from "@/lib/crypto";

/**
 * Autenticación propia: email + contraseña (scrypt), sesiones opacas en BD
 * (en la cookie sólo va un token aleatorio; en la BD, su SHA-256) y TOTP.
 */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = "mb_session";
const SESSION_DAYS = 30;
const MAX_FAILED = 8; // por cuenta → bloqueo temporal
const LOCK_MINUTES = 15;
const IP_MAX = 30; // intentos por IP en 15 min

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pw.normalize("NFKC"), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${h.toString("base64url")}`;
}

export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  // Sin hash se compara igualmente contra uno ficticio para no revelar por tiempo si la cuenta existe
  const parts = (stored ?? "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64url");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64url"), expected.length || 64, { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return !!stored && got.length === expected.length && timingSafeEqual(got, expected);
}

export function passwordProblem(pw: string): string | null {
  if (pw.length < 10) return "La contraseña debe tener al menos 10 caracteres.";
  if (pw.length > 200) return "La contraseña es demasiado larga.";
  if (/^(.)\1+$/.test(pw) || /^(0123456789|1234567890|contraseña|password)/i.test(pw)) return "Esa contraseña es demasiado fácil de adivinar.";
  return null;
}

async function requestMeta() {
  const h = await headers();
  return { ip: h.get("x-forwarded-for")?.split(",")[0].trim() ?? h.get("x-real-ip") ?? null, ua: h.get("user-agent")?.slice(0, 300) ?? null };
}

/** Limita intentos por IP (además del bloqueo por cuenta). Devuelve false si hay que frenar. */
export async function allowAttempt(): Promise<boolean> {
  const { ip } = await requestMeta();
  if (!ip) return true;
  const sql = db();
  const [r] = await sql`select count(*)::int as n from auth.login_attempts where ip = ${ip} and at > now() - interval '15 minutes'`;
  if (r.n >= IP_MAX) return false;
  await sql`insert into auth.login_attempts(ip) values (${ip})`;
  return true;
}

export type LoginResult = { ok: true; userId: string; needsMfa: boolean } | { ok: false; error: string };

export async function checkCredentials(email: string, password: string): Promise<LoginResult> {
  const sql = db();
  const [u] = await sql`select id, password_hash, totp_enabled_at, failed_logins, locked_until from auth.users where lower(email) = lower(${email})`;
  if (u?.locked_until && new Date(u.locked_until) > new Date()) {
    await verifyPassword(password, null);
    return { ok: false, error: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo." };
  }
  const ok = await verifyPassword(password, u?.password_hash ?? null);
  if (!u || !ok) {
    if (u) {
      await sql`update auth.users set failed_logins = failed_logins + 1,
        locked_until = case when failed_logins + 1 >= ${MAX_FAILED} then now() + make_interval(mins => ${LOCK_MINUTES}) else locked_until end
        where id = ${u.id}`;
    }
    return { ok: false, error: "Email o contraseña incorrectos." };
  }
  await sql`update auth.users set failed_logins = 0, locked_until = null, last_sign_in_at = now() where id = ${u.id}`;
  return { ok: true, userId: u.id, needsMfa: !!u.totp_enabled_at };
}

export async function createUser(email: string, password: string): Promise<{ id: string } | { error: string }> {
  const sql = db();
  const hash = await hashPassword(password);
  const [u] = await sql`insert into auth.users(id, email, password_hash) values (${randomUUID()}, ${email.toLowerCase()}, ${hash})
    on conflict do nothing returning id`;
  return u ? { id: u.id } : { error: "Ya existe una cuenta con ese email. Entra con tu contraseña." };
}

export async function startSession(userId: string, aal: "aal1" | "aal2") {
  const token = randomToken(32);
  const { ip, ua } = await requestMeta();
  await db()`insert into auth.sessions(id, user_id, aal, expires_at, ip, user_agent)
    values (${sha256(token)}, ${userId}, ${aal}, now() + make_interval(days => ${SESSION_DAYS}), ${ip}, ${ua})`;
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400 });
}

export interface SessionRow {
  sid: string;
  user_id: string;
  email: string;
  aal: "aal1" | "aal2";
  has_mfa: boolean;
}

export async function readSession(): Promise<SessionRow | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || token.length > 100) return null;
  const sql = db();
  const [s] = await sql`select s.id as sid, s.user_id, u.email, s.aal, (u.totp_enabled_at is not null) as has_mfa, s.last_seen_at
    from auth.sessions s join auth.users u on u.id = s.user_id where s.id = ${sha256(token)} and s.expires_at > now()`;
  if (!s) return null;
  if (Date.now() - new Date(s.last_seen_at).getTime() > 3600_000) {
    await sql`update auth.sessions set last_seen_at = now() where id = ${s.sid}`;
  }
  return s as unknown as SessionRow;
}

export async function endSession() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await db()`delete from auth.sessions where id = ${sha256(token)}`;
  store.delete(SESSION_COOKIE);
}

// ---------- TOTP ----------

const TOTP_TOLERANCE = 30; // ±1 periodo para relojes desajustados

export async function checkTotp(userId: string, code: string, secretOverride?: string): Promise<boolean> {
  const token = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(token)) return false;
  const sql = db();
  const [u] = await sql`select totp_secret_enc, totp_last_step from auth.users where id = ${userId}`;
  const secret = secretOverride ?? (u?.totp_secret_enc ? decrypt(u.totp_secret_enc) : null);
  if (!secret) return false;
  const r = await verifyTotp({ secret, token, epochTolerance: TOTP_TOLERANCE });
  if (!r.valid) return false;
  const step = "timeStep" in r && typeof r.timeStep === "number" ? r.timeStep : Math.floor(Date.now() / 30000);
  // Un mismo código no se acepta dos veces
  const [ok] = await sql`update auth.users set totp_last_step = ${step} where id = ${userId} and (totp_last_step is null or totp_last_step < ${step}) returning 1`;
  return !!ok;
}

export async function beginTotpEnrollment(userId: string, email: string): Promise<{ secret: string; uri: string }> {
  const secret = generateSecret();
  const uri = generateURI({ issuer: "MuebleBot", label: email, secret });
  // Se guarda cifrado pero sin activar hasta que el usuario confirme un código
  await db()`update auth.users set totp_secret_enc = ${encrypt(secret)}, totp_enabled_at = null where id = ${userId}`;
  return { secret, uri };
}

/** Alta en curso (secreto guardado pero sin confirmar), para volver a mostrar el QR tras un código erróneo. */
export async function pendingTotp(userId: string, email: string): Promise<{ secret: string; uri: string } | null> {
  const [u] = await db()`select totp_secret_enc from auth.users where id = ${userId} and totp_enabled_at is null`;
  if (!u?.totp_secret_enc) return null;
  const secret = decrypt(u.totp_secret_enc);
  return { secret, uri: generateURI({ issuer: "MuebleBot", label: email, secret }) };
}

export async function confirmTotpEnrollment(userId: string, code: string): Promise<boolean> {
  if (!(await checkTotp(userId, code))) return false;
  await db()`update auth.users set totp_enabled_at = now() where id = ${userId}`;
  return true;
}

export async function disableTotp(userId: string) {
  await db()`update auth.users set totp_secret_enc = null, totp_enabled_at = null, totp_last_step = null where id = ${userId}`;
}

export async function elevateSession(sid: string) {
  await db()`update auth.sessions set aal = 'aal2' where id = ${sid}`;
}
