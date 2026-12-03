/**
 * Prepara una base de datos desechable (mb_e2e) con datos de demostración y un
 * Redis limpio. Lo ejecuta el webServer de Playwright antes de arrancar Next.js.
 */
import postgres from "postgres";
import IORedis from "ioredis";
import { execFileSync } from "node:child_process";
import { migrate } from "../../scripts/migrate";
import { E2E_DATABASE_URL, E2E_ENV } from "./env";

const adminUrl = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
await admin.unsafe("drop database if exists mb_e2e with (force)");
await admin.unsafe("create database mb_e2e");
await admin.end();
await migrate(E2E_DATABASE_URL, { authStub: true });
execFileSync("npx", ["tsx", "scripts/seed-demo.ts"], { env: { ...process.env, ...E2E_ENV }, stdio: "inherit" });
const r = new IORedis(E2E_ENV.REDIS_URL);
await r.flushdb();
await r.quit();
