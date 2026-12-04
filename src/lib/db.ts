import postgres from "postgres";
import { env } from "./env";

/**
 * Conexión a PostgreSQL (Neon) para el backend.
 * IMPORTANTE: todas las consultas de negocio deben filtrar por org_id.
 */
type Sql = postgres.Sql<Record<string, never>>;
const g = globalThis as unknown as { __sql?: Sql };

export function db(): Sql {
  if (!g.__sql) {
    const e = env();
    g.__sql = postgres(e.DATABASE_URL, {
      max: e.DATABASE_POOL_MAX,
      idle_timeout: 30,
      connect_timeout: 15,
      prepare: !/-pooler\./.test(e.DATABASE_URL), // Pooler de Neon (PgBouncer en modo transacción)
      onnotice: () => {},
      transform: { undefined: null },
    }) as Sql;
  }
  return g.__sql;
}

export async function closeDb() {
  if (g.__sql) {
    await g.__sql.end({ timeout: 5 });
    g.__sql = undefined;
  }
}

export type Tx = postgres.TransactionSql<Record<string, never>>;
export type DbLike = Sql | Tx;
