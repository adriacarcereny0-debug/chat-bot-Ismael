/**
 * Verificación REAL de integraciones (sólo lecturas; no envía mensajes ni cobra).
 *
 *   railway run npm run verify             # con las variables del worker en Railway
 *   npx tsx --env-file=.env.staging scripts/verify-integrations.ts
 *
 * Cada comprobación termina en OK, FALTA (no configurado) o ERROR (configurado pero falla).
 * Sale con código 1 si hay algún ERROR. No imprime secretos.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import IORedis from "ioredis";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import Stripe from "stripe";
import { list } from "@vercel/blob";
import { decrypt } from "@/lib/crypto";
import { DEFAULT_MODELS } from "@/ai/routing";

type R = "OK" | "FALTA" | "ERROR" | "AVISO";
const results: { area: string; r: R; msg: string }[] = [];
const out = (area: string, r: R, msg: string) => {
  results.push({ area, r, msg });
  const icon = { OK: "✔", FALTA: "·", ERROR: "✘", AVISO: "!" }[r];
  console.log(`${icon} [${r}] ${area}: ${msg}`);
};
const e = process.env;
const err = (x: unknown) => (x as Error)?.message?.slice(0, 200) ?? String(x);

async function check(area: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (x) {
    out(area, "ERROR", err(x));
  }
}

async function main() {
  console.log(`Entorno: APP_ENV=${e.APP_ENV ?? "local"} · APP_URL=${e.APP_URL ?? "(sin definir)"}\n`);
  if (e.APP_ENV === "production" && e.STRIPE_SECRET_KEY?.startsWith("sk_test_")) out("Stripe", "AVISO", "Producción con clave de pruebas: los cobros no serán reales");

  // ── Cifrado ──
  await check("Cifrado", async () => {
    if (!e.ENCRYPTION_KEY) return out("Cifrado", "FALTA", "ENCRYPTION_KEY (openssl rand -base64 32)");
    const n = Buffer.from(e.ENCRYPTION_KEY, "base64").length;
    out("Cifrado", n === 32 ? "OK" : "ERROR", n === 32 ? "clave de 32 bytes" : `la clave decodifica a ${n} bytes; deben ser 32`);
  });

  // ── Base de datos ──
  let sql: postgres.Sql | null = null;
  await check("Base de datos", async () => {
    if (!e.DATABASE_URL) return out("Base de datos", "FALTA", "DATABASE_URL");
    sql = postgres(e.DATABASE_URL, { max: 1, connect_timeout: 10, onnotice: () => {} });
    const [v] = await sql`select current_setting('server_version') as v`;
    const files = readdirSync(path.join(process.cwd(), "db/migrations")).filter((f) => f.endsWith(".sql"));
    const applied = (await sql`select name from public._migrations`.catch(() => [])).map((r) => r.name as string);
    const missing = files.filter((f) => !applied.includes(f));
    if (missing.length) out("Base de datos", "ERROR", `Postgres ${v.v}; faltan migraciones: ${missing.join(", ")} (npm run db:migrate)`);
    else out("Base de datos", "OK", `Postgres ${v.v}; ${files.length} migraciones aplicadas`);
    const noRls = await sql`select tablename from pg_tables where schemaname = 'public' and not rowsecurity and tablename <> '_migrations'`;
    if (noRls.length) out("Base de datos", "ERROR", `tablas sin RLS: ${noRls.map((t) => t.tablename).join(", ")}`);
  });

  // ── Redis ──
  await check("Redis", async () => {
    if (!e.REDIS_URL) return out("Redis", "OK", "no se usa: los mensajes se procesan dentro de Vercel (sin worker)");
    const r = new IORedis(e.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 8000, lazyConnect: true });
    await r.connect();
    const pong = await r.ping();
    const policy = ((await r.config("GET", "maxmemory-policy").catch(() => [])) as string[])[1];
    await r.quit();
    out("Redis", "OK", `${pong}${policy ? ` · maxmemory-policy=${policy}` : ""}`);
    if (policy && policy !== "noeviction") out("Redis", "AVISO", "BullMQ necesita maxmemory-policy=noeviction para no perder trabajos");
  });

  // ── Usuarios (auth propia) ──
  await check("Usuarios", async () => {
    if (!sql) return;
    const [u] = await (sql as postgres.Sql)`select count(*)::int as n, count(*) filter (where totp_enabled_at is not null)::int as mfa from auth.users`;
    const [pa] = await (sql as postgres.Sql)`select count(*)::int as n from public.platform_admins`;
    out("Usuarios", "OK", `${u.n} usuarios (${u.mfa} con 2FA); ${pa.n} administradores de plataforma`);
    if (!pa.n) out("Usuarios", "AVISO", "no hay administrador de plataforma: crea tu cuenta y ejecuta npm run admin:grant -- tu@email");
  });

  // ── Almacenamiento (Vercel Blob) ──
  await check("Vercel Blob", async () => {
    if (!e.BLOB_READ_WRITE_TOKEN) return out("Vercel Blob", "FALTA", "BLOB_READ_WRITE_TOKEN (Vercel → Storage → Blob → Connect Project)");
    const r = await list({ limit: 1, token: e.BLOB_READ_WRITE_TOKEN });
    out("Vercel Blob", "OK", `almacén accesible${r.blobs.length ? "" : " (vacío)"}`);
  });

  // ── Anthropic ──
  await check("Anthropic", async () => {
    if (!e.ANTHROPIC_API_KEY) return out("Anthropic", "FALTA", "ANTHROPIC_API_KEY (o clave propia de cada empresa en Ajustes → Integraciones)");
    const a = new Anthropic({ apiKey: e.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 15_000 });
    for (const m of new Set(Object.values(DEFAULT_MODELS.anthropic))) {
      await a.models.retrieve(m).then(() => out("Anthropic", "OK", `modelo ${m} disponible`)).catch((x) => out("Anthropic", "ERROR", `${m}: ${err(x)}`));
    }
  });

  // ── OpenAI (audio, embeddings y proveedor alternativo) ──
  await check("OpenAI", async () => {
    if (!e.OPENAI_API_KEY) return out("OpenAI", "FALTA", "OPENAI_API_KEY (necesaria para transcribir audios y para la búsqueda semántica)");
    const o = new OpenAI({ apiKey: e.OPENAI_API_KEY, maxRetries: 0, timeout: 15_000 });
    for (const m of [e.TRANSCRIPTION_MODEL ?? "gpt-4o-mini-transcribe", e.EMBEDDING_MODEL ?? "text-embedding-3-small"]) {
      await o.models.retrieve(m).then(() => out("OpenAI", "OK", `modelo ${m} disponible`)).catch((x) => out("OpenAI", "ERROR", `${m}: ${err(x)}`));
    }
  });

  // ── Meta / WhatsApp ──
  const graph = `${e.META_GRAPH_BASE_URL ?? "https://graph.facebook.com"}/${e.META_GRAPH_VERSION ?? "v26.0"}`;
  await check("Meta (app)", async () => {
    if (!e.META_APP_ID || !e.META_APP_SECRET) return out("Meta (app)", "FALTA", "META_APP_ID y META_APP_SECRET");
    const r = await fetch(`${graph}/${e.META_APP_ID}?fields=name&access_token=${encodeURIComponent(`${e.META_APP_ID}|${e.META_APP_SECRET}`)}`);
    const j = (await r.json()) as { name?: string; error?: { message: string } };
    out("Meta (app)", r.ok ? "OK" : "ERROR", r.ok ? `app «${j.name}» (id y secreto correctos)` : (j.error?.message ?? `HTTP ${r.status}`));
    if (!e.NEXT_PUBLIC_META_ES_CONFIG_ID) out("Meta (app)", "FALTA", "NEXT_PUBLIC_META_ES_CONFIG_ID (configuración de Embedded Signup)");
    if (e.NEXT_PUBLIC_META_APP_ID && e.NEXT_PUBLIC_META_APP_ID !== e.META_APP_ID) out("Meta (app)", "ERROR", "NEXT_PUBLIC_META_APP_ID no coincide con META_APP_ID");
  });
  await check("Webhook WhatsApp", async () => {
    if (!e.APP_URL || !e.META_WEBHOOK_VERIFY_TOKEN || e.APP_URL.includes("localhost")) return out("Webhook WhatsApp", "FALTA", "APP_URL pública y META_WEBHOOK_VERIFY_TOKEN");
    const challenge = String(Date.now());
    const r = await fetch(`${e.APP_URL}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(e.META_WEBHOOK_VERIFY_TOKEN)}&hub.challenge=${challenge}`);
    const body = await r.text();
    out("Webhook WhatsApp", r.ok && body === challenge ? "OK" : "ERROR", r.ok && body === challenge ? `${e.APP_URL}/api/webhooks/whatsapp responde a la verificación de Meta` : `respuesta ${r.status}`);
  });
  await check("Números WhatsApp", async () => {
    if (!sql) return;
    const accs = await sql`select w.display_phone, w.phone_number_id, w.waba_id, w.access_token_enc, w.coexistence, w.status, o.name as org, o.test_mode
      from whatsapp_accounts w join organizations o on o.id = w.org_id where w.status = 'connected'`;
    if (!accs.length) return out("Números WhatsApp", "FALTA", "ningún número conectado (Ajustes → WhatsApp → Conectar con Meta)");
    for (const a of accs) {
      const token = decrypt(a.access_token_enc);
      const r = await fetch(`${graph}/${a.phone_number_id}?fields=display_phone_number,verified_name,quality_rating,code_verification_status,platform_type,throughput`, { headers: { authorization: `Bearer ${token}` } });
      const j = (await r.json()) as Record<string, unknown> & { error?: { message: string } };
      if (!r.ok) { out("Números WhatsApp", "ERROR", `${a.org} ${a.display_phone}: ${j.error?.message}`); continue; }
      const s = await fetch(`${graph}/${a.waba_id}/subscribed_apps`, { headers: { authorization: `Bearer ${token}` } });
      const sj = (await s.json()) as { data?: unknown[] };
      out("Números WhatsApp", sj.data?.length ? "OK" : "ERROR",
        `${a.org} · ${j.display_phone_number} «${j.verified_name}» · calidad ${j.quality_rating ?? "—"} · ${j.platform_type ?? ""}${a.coexistence ? " · coexistencia" : ""}${a.test_mode ? " · EMPRESA EN MODO PRUEBA" : ""}${sj.data?.length ? "" : " · la WABA NO está suscrita a la app (no llegarán mensajes)"}`);
    }
  });

  // ── Stripe ──
  await check("Stripe", async () => {
    if (e.SALES_FEATURES !== "true") return out("Stripe", "OK", "no se usa: módulo de ventas desactivado (SALES_FEATURES=false)");
    if (!e.STRIPE_SECRET_KEY) return out("Stripe", "FALTA", "STRIPE_SECRET_KEY (o clave propia de cada empresa)");
    const s = new Stripe(e.STRIPE_SECRET_KEY, { maxNetworkRetries: 0, timeout: 15_000 });
    const b = await s.balance.retrieve();
    out("Stripe", "OK", b.livemode ? "clave REAL (cobros reales)" : "clave de pruebas");
    if (!e.STRIPE_WEBHOOK_SECRET) out("Stripe", "FALTA", "STRIPE_WEBHOOK_SECRET");
    const hooks = await s.webhookEndpoints.list({ limit: 100 });
    const url = `${e.APP_URL}/api/webhooks/stripe`;
    const hook = hooks.data.find((h) => h.url === url);
    out("Stripe", hook ? "OK" : "ERROR", hook ? `webhook ${url} (${hook.status})` : `no hay endpoint de webhook para ${url}`);
  });

  // ── Panel ──
  await check("Panel", async () => {
    if (!e.APP_URL || e.APP_URL.includes("localhost")) return out("Panel", "FALTA", "APP_URL pública");
    const r = await fetch(`${e.APP_URL}/api/health`);
    out("Panel", r.ok ? "OK" : "ERROR", `${e.APP_URL}/api/health → ${r.status} ${(await r.text()).slice(0, 120)}`);
  });

  if (sql) await (sql as postgres.Sql).end();
  const errors = results.filter((r) => r.r === "ERROR").length;
  const missing = results.filter((r) => r.r === "FALTA").length;
  console.log(`\nResumen: ${results.filter((r) => r.r === "OK").length} OK · ${missing} sin configurar · ${errors} con error`);
  process.exit(errors ? 1 : 0);
}

main();
