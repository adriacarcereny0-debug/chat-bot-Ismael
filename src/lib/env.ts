import { z } from "zod";

/**
 * Variables de entorno validadas. Se evalúan de forma perezosa para que
 * `next build` no falle en entornos sin secretos; cualquier acceso real
 * a una variable obligatoria ausente lanza un error explícito.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Entorno lógico: staging usa recursos separados de producción y nunca cobra de verdad. */
  APP_ENV: z.enum(["local", "staging", "production"]).default("local"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** Opcional. Sin Redis todo se procesa dentro de Vercel (sin worker aparte). */
  REDIS_URL: z.string().optional(),
  /** Secreto con el que Vercel Cron llama a /api/cron. */
  CRON_SECRET: z.string().optional(),
  /** Ventas, pedidos, pagos (Stripe), entregas y automatizaciones. Desactivado: chatbot sencillo de atención. */
  SALES_FEATURES: z.enum(["true", "false"]).default("false"),
  ENCRYPTION_KEY: z.string().min(1), // 32 bytes en base64
  /** Almacén privado de Vercel Blob (fotos, audios, documentos). Lo crea Vercel al conectar el almacén. */
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  META_GRAPH_VERSION: z.string().default("v26.0"),
  META_GRAPH_BASE_URL: z.string().url().default("https://graph.facebook.com"),
  NEXT_PUBLIC_META_APP_ID: z.string().optional(),
  NEXT_PUBLIC_META_ES_CONFIG_ID: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  TRANSCRIPTION_MODEL: z.string().default("gpt-4o-mini-transcribe"),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  LOG_LEVEL: z.enum(["silent", "fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(25),
  WA_SEND_RATE_PER_SECOND: z.coerce.number().int().positive().default(20),
  DEV_AUTH_BYPASS_EMAIL: z.string().optional(),
});

export type Env = z.infer<typeof schema>;
let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuración inválida: ${issues}`);
  }
  if (parsed.data.NODE_ENV === "production" && parsed.data.DEV_AUTH_BYPASS_EMAIL) {
    throw new Error("DEV_AUTH_BYPASS_EMAIL no está permitido en producción");
  }
  if (parsed.data.APP_ENV !== "production" && isLiveStripeKey(parsed.data.STRIPE_SECRET_KEY)) {
    throw new Error("Fuera de producción sólo se admiten claves de Stripe de pruebas (sk_test_/rk_test_)");
  }
  cached = parsed.data;
  return cached;
}

export function isLiveStripeKey(key: string | null | undefined): boolean {
  return !!key && /^(sk|rk)_live_/.test(key);
}

export function resetEnvCache() {
  cached = null;
}

export function requireEnv<K extends keyof Env>(key: K): NonNullable<Env[K]> {
  const v = env()[key];
  if (v === undefined || v === null || v === "") throw new Error(`Falta la variable de entorno ${String(key)}`);
  return v as NonNullable<Env[K]>;
}

/** Con Redis hay colas BullMQ y worker aparte; sin él todo se procesa en Vercel. */
export function redisEnabled(): boolean {
  return !!env().REDIS_URL;
}

/** Módulos de venta (presupuestos, pedidos, pagos, entregas, automatizaciones). */
export function salesEnabled(): boolean {
  return env().SALES_FEATURES === "true";
}
