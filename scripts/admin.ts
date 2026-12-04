/**
 * Tareas de administración de cuentas (se ejecutan con la DATABASE_URL del entorno):
 *
 *   npm run admin:grant -- tu@email               # da acceso a /admin (superadministración)
 *   npm run admin:reset-password -- cliente@email # genera una contraseña temporal y cierra sus sesiones
 *   npm run admin:reset-2fa -- cliente@email      # quita la verificación en dos pasos (móvil perdido)
 *
 * Comprueba siempre la identidad de quien lo pide antes de restablecer nada.
 */
import postgres from "postgres";
import { randomBytes, scrypt as scryptCb } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, o: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

async function hash(pw: string) {
  const salt = randomBytes(16);
  const h = await scrypt(pw.normalize("NFKC"), salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString("base64url")}$${h.toString("base64url")}`;
}

const [cmd, email] = process.argv.slice(2);
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url || !cmd || !email) {
  console.error("Uso: tsx scripts/admin.ts <grant|reset-password|reset-2fa> <email>  (con DATABASE_URL definida)");
  process.exit(1);
}
const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const [u] = await sql`select id from auth.users where lower(email) = lower(${email})`;
  if (!u) throw new Error(`No existe ninguna cuenta con el email ${email}. Primero regístrate en la web.`);
  if (cmd === "grant") {
    await sql`insert into public.platform_admins(user_id) values (${u.id}) on conflict do nothing`;
    console.log(`✔ ${email} es administrador de la plataforma. Activa la verificación en dos pasos para entrar en /admin.`);
  } else if (cmd === "reset-password") {
    const temp = randomBytes(9).toString("base64url");
    await sql`update auth.users set password_hash = ${await hash(temp)}, failed_logins = 0, locked_until = null where id = ${u.id}`;
    await sql`update auth.sessions set expires_at = now() where user_id = ${u.id}`;
    console.log(`✔ Contraseña temporal de ${email}: ${temp}\n  Entrégasela por un canal seguro (en persona o por teléfono).`);
  } else if (cmd === "reset-2fa") {
    await sql`update auth.users set totp_secret_enc = null, totp_enabled_at = null, totp_last_step = null where id = ${u.id}`;
    await sql`update auth.sessions set expires_at = now() where user_id = ${u.id}`;
    console.log(`✔ Verificación en dos pasos desactivada para ${email}. Deberá volver a activarla.`);
  } else {
    throw new Error(`Orden desconocida: ${cmd}`);
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await sql.end();
}
