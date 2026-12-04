/**
 * Entorno aislado para e2e: base de datos propia, sin claves reales.
 * Misma configuración que el despliegue en Vercel: sin Redis ni worker y chatbot sencillo (sin ventas).
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
const admin = process.env.TEST_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";
export const E2E_DATABASE_URL = admin.replace(/\/[^/]*$/, "/mb_e2e");
export const E2E_USER = "e2e@mueblebot.local";
export const E2E_WEBHOOK_SECRET = "e2e-app-secret";
export const E2E_VERIFY_TOKEN = "e2e-verify-token";

export const E2E_ENV: Record<string, string> = {
  NODE_ENV: "development",
  APP_URL: `http://localhost:${E2E_PORT}`,
  DATABASE_URL: E2E_DATABASE_URL,
  SALES_FEATURES: "false",
  REDIS_URL: "", // vacío a propósito: anula el de .env.local (sin Redis, como en Vercel)
  CRON_SECRET: "e2e-cron-secret",
  ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  DEV_AUTH_BYPASS_EMAIL: E2E_USER,
  META_APP_SECRET: E2E_WEBHOOK_SECRET,
  META_WEBHOOK_VERIFY_TOKEN: E2E_VERIFY_TOKEN,
  META_GRAPH_BASE_URL: "https://graph.invalid",
  LOG_LEVEL: "warn",
};
