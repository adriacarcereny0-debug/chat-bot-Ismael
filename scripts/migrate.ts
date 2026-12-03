/**
 * Aplica las migraciones de supabase/migrations en orden, registrándolas en
 * public._migrations. Funciona contra Supabase (DATABASE_URL directa) y contra
 * PostgreSQL local. Con LOCAL_AUTH_STUB=1 crea un esquema "auth" mínimo y los
 * roles anon/authenticated para poder ejecutar las pruebas sin Supabase.
 */
import postgres from "postgres";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export async function migrate(databaseUrl: string, opts: { authStub?: boolean; log?: boolean } = {}) {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    if (opts.authStub) {
      await sql.unsafe(`
        do $$ begin
          if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
          if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        end $$;
        create schema if not exists auth;
        create table if not exists auth.users (id uuid primary key, email text);
        create or replace function auth.uid() returns uuid language sql stable as
          $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        grant usage on schema auth to authenticated, anon;
        grant usage on schema public to authenticated, anon;
      `);
    }
    await sql`create table if not exists public._migrations (name text primary key, applied_at timestamptz not null default now())`;
    const dir = path.resolve(import.meta.dirname, "../supabase/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const done = new Set((await sql`select name from public._migrations`).map((r) => r.name as string));
    for (const f of files) {
      if (done.has(f)) continue;
      const body = readFileSync(path.join(dir, f), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`insert into public._migrations(name) values (${f})`;
      });
      if (opts.log) console.log(`✔ ${f}`);
    }
    if (opts.authStub) {
      await sql.unsafe(`grant select, insert, update, delete on all tables in schema public to authenticated;`);
    }
  } finally {
    await sql.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL no definida");
    process.exit(1);
  }
  migrate(url, { authStub: process.env.LOCAL_AUTH_STUB === "1", log: true })
    .then(() => console.log("Migraciones aplicadas"))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
