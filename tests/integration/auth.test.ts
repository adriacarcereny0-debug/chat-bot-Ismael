import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generate } from "otplib";

// Cookies y cabeceras de Next simuladas en memoria
const jar = new Map<string, string>();
const hdrs = new Map<string, string>([["x-forwarded-for", "203.0.113.7"], ["user-agent", "vitest"]]);
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)! } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
  headers: async () => ({ get: (k: string) => hdrs.get(k.toLowerCase()) ?? null }),
}));

import { db, closeDb } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import {
  SESSION_COOKIE,
  beginTotpEnrollment,
  checkCredentials,
  checkTotp,
  confirmTotpEnrollment,
  createUser,
  elevateSession,
  endSession,
  hashPassword,
  readSession,
  startSession,
  verifyPassword,
} from "@/server/session";

const EMAIL = "Dueno@Tienda.test";
const PW = "una-contraseña-larga";

afterAll(async () => {
  await closeDb();
});

beforeEach(async () => {
  jar.clear();
  const sql = db();
  await sql`truncate auth.sessions, auth.login_attempts`;
  await sql`delete from auth.users where email like '%@tienda.test'`;
});

describe("contraseñas", () => {
  it("scrypt con sal: el mismo texto da hashes distintos y sólo valida la contraseña correcta", async () => {
    const a = await hashPassword(PW);
    const b = await hashPassword(PW);
    expect(a).not.toEqual(b);
    expect(a).not.toContain(PW);
    expect(await verifyPassword(PW, a)).toBe(true);
    expect(await verifyPassword(PW + "x", a)).toBe(false);
    expect(await verifyPassword(PW, null)).toBe(false);
  });
});

describe("alta e inicio de sesión", () => {
  it("el email no distingue mayúsculas y no se puede registrar dos veces", async () => {
    const r = await createUser(EMAIL, PW);
    expect("id" in r).toBe(true);
    const again = await createUser(EMAIL.toLowerCase(), PW);
    expect("error" in again).toBe(true);
    const ok = await checkCredentials("dueno@tienda.test", PW);
    expect(ok.ok).toBe(true);
  });

  it("mismo mensaje para email inexistente y contraseña errónea; bloqueo tras 8 fallos", async () => {
    await createUser(EMAIL, PW);
    const noUser = await checkCredentials("nadie@tienda.test", PW);
    const badPw = await checkCredentials(EMAIL, "mala-contraseña-1");
    expect(noUser).toEqual(badPw);
    for (let i = 0; i < 7; i++) await checkCredentials(EMAIL, "mala-contraseña-1");
    const locked = await checkCredentials(EMAIL, PW); // incluso con la correcta
    expect(locked.ok).toBe(false);
    expect(!locked.ok && locked.error).toMatch(/Demasiados intentos/);
  });

  it("la cookie sólo lleva un token aleatorio; en la BD se guarda su hash y cerrar sesión la invalida", async () => {
    const u = await createUser(EMAIL, PW);
    if (!("id" in u)) throw new Error("alta fallida");
    await startSession(u.id, "aal1");
    const token = jar.get(SESSION_COOKIE)!;
    expect(token.length).toBeGreaterThan(30);
    const [row] = await db()`select id from auth.sessions where user_id = ${u.id}`;
    expect(row.id).not.toEqual(token);
    const s = await readSession();
    expect(s?.email).toBe("dueno@tienda.test");
    await endSession();
    jar.set(SESSION_COOKIE, token); // reutilizar el token robado no sirve
    expect(await readSession()).toBeNull();
  });

  it("una sesión caducada no vale", async () => {
    const u = await createUser(EMAIL, PW);
    if (!("id" in u)) throw new Error("alta fallida");
    await startSession(u.id, "aal1");
    await db()`update auth.sessions set expires_at = now() - interval '1 second' where user_id = ${u.id}`;
    expect(await readSession()).toBeNull();
  });
});

describe("verificación en dos pasos (TOTP)", () => {
  it("alta, código correcto eleva la sesión, el secreto se guarda cifrado y un código no se reutiliza", async () => {
    const u = await createUser(EMAIL, PW);
    if (!("id" in u)) throw new Error("alta fallida");
    await startSession(u.id, "aal1");
    const { secret } = await beginTotpEnrollment(u.id, EMAIL);
    const [row] = await db()`select totp_secret_enc from auth.users where id = ${u.id}`;
    expect(row.totp_secret_enc).not.toContain(secret);
    expect(decrypt(row.totp_secret_enc)).toBe(secret);

    expect(await confirmTotpEnrollment(u.id, "000000")).toBe(false);
    const code = await generate({ secret });
    expect(await confirmTotpEnrollment(u.id, code)).toBe(true);
    expect(await checkTotp(u.id, code)).toBe(false); // repetición del mismo código

    const login = await checkCredentials(EMAIL, PW);
    expect(login.ok && login.needsMfa).toBe(true);
    const s = await readSession();
    expect(s?.has_mfa).toBe(true);
    expect(s?.aal).toBe("aal1");
    await elevateSession(s!.sid);
    expect((await readSession())?.aal).toBe("aal2");
  });
});
