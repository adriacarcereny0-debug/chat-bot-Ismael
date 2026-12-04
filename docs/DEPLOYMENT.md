# Despliegue: Vercel (+ Neon y Blob) + Railway

> **Configuración actual (diciembre 2026): solo Vercel + Neon, chatbot sencillo.** Sin `REDIS_URL` no hay worker ni Railway: cada mensaje se procesa en la función del webhook (`after()`), con cerrojos y límites en Postgres y un barrido de recuperación que se lanza con los avisos de Meta y con Vercel Cron (`/api/cron`). Con `SALES_FEATURES=false` están desactivados ventas, pagos (Stripe), entregas y automatizaciones. Lo que este documento dice de Redis, Railway o Stripe aplica solo si se activan. Guía vigente: [STAGING.md](STAGING.md).


| Pieza | Servicio | Por qué |
| --- | --- | --- |
| Base de datos | **Neon** (Fráncfort), conectada desde Vercel → Storage | Postgres gestionado con RLS, ramas y restauración a un instante |
| Archivos | **Vercel Blob** privado (fra1) | Fotos, audios y documentos; sólo URL firmadas de corta duración |
| Inicio de sesión | **Propio de la app** | Email + contraseña (scrypt), sesiones en BD y 2FA TOTP; sin servicio externo |
| Web (panel, API, webhooks) | **Vercel** | Next.js sin servidor; los webhooks sólo persisten y encolan |
| Worker de colas | **Railway** (Docker) | Proceso persistente: BullMQ no puede vivir en funciones sin servidor |
| Redis | **Railway Redis** o cualquier Redis 6.2+ gestionado | Colas, rate limiting y locks |

Para cumplir el RGPD, usa la **misma región europea** en todo: por ejemplo Neon `aws-eu-central-1` (Fráncfort), Vercel `fra1` (ya configurado en `vercel.json`), Blob `fra1` y Railway `europe-west`.

## 1. Neon y Vercel Blob

1. En el proyecto de Vercel → **Storage** → **Create Database** → **Neon** → región Fráncfort → **Connect** al proyecto. Vercel crea `DATABASE_URL` (pooler, para la web) y `DATABASE_URL_UNPOOLED` (directa, para el worker y las migraciones). El código desactiva las sentencias preparadas automáticamente con el host `-pooler`.
2. **Migraciones** con la cadena directa:
   ```bash
   DATABASE_URL="<DATABASE_URL_UNPOOLED>" npm run db:migrate
   ```
   Crean el esquema `auth` (usuarios, sesiones), las extensiones (`pgcrypto`, `pg_trgm`, `unaccent`, `vector`), las tablas, RLS y las funciones. En producción usa un plan de Neon con restauración a un instante (PITR) suficiente.
3. **Storage → Create Database → Blob** → acceso **Private**, región `fra1` → **Connect**. Crea `BLOB_READ_WRITE_TOKEN`.
4. **Primer superadministrador**: tras registrarte en el panel:
   ```bash
   DATABASE_URL="<DATABASE_URL_UNPOOLED>" npm run admin:grant -- tu@empresa.com
   ```
   Contraseñas olvidadas y móviles perdidos: `npm run admin:reset-password -- email` y `npm run admin:reset-2fa -- email` (comprueba antes la identidad de quien lo pide).

## 2. Vercel (web)

1. Importa el repositorio. Framework: Next.js (detectado). `vercel.json` fija la región y la duración de los webhooks.
2. Variables de entorno (*Production* y *Preview* por separado):

   | Variable | Valor |
   | --- | --- |
   | `APP_URL` | `https://TU_DOMINIO` |
   | `DATABASE_URL` | La de Neon con pooler (la crea Vercel) |
   | `DATABASE_POOL_MAX` | `3` (cada instancia sin servidor abre su propio pool) |
   | `REDIS_URL` | URL pública con TLS (`rediss://…`) del Redis de Railway |
   | `ENCRYPTION_KEY` | La misma que el worker |
   | `BLOB_READ_WRITE_TOKEN` | Lo crea Vercel al conectar el almacén Blob |
   | `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_ES_CONFIG_ID` | Ver [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) |
   | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Opcionales si cada empresa guarda las suyas |
   | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Opcionales (cuenta de plataforma) |

   **Nunca** definas `DEV_AUTH_BYPASS_EMAIL` en producción: la aplicación se niega a arrancar si la ve con `NODE_ENV=production`.
3. Dominio propio con HTTPS. Las cabeceras de seguridad (HSTS, `X-Frame-Options`, etc.) ya van en `next.config.ts`.

## 3. Railway (worker + Redis)

1. Nuevo proyecto → **Redis** (plantilla oficial). Usa la URL interna para el worker y la pública con TLS para Vercel.
2. Nuevo servicio desde el repositorio. `railway.json` construye `deploy/worker.Dockerfile` y arranca `node --import tsx src/worker/index.ts`, con reinicio ante fallos.
3. Variables: las mismas que en Vercel, salvo:
   - `DATABASE_URL` con la conexión **directa** de Neon (`DATABASE_URL_UNPOOLED`) y `DATABASE_POOL_MAX=10`
   - `REDIS_URL` interna
   - `WORKER_CONCURRENCY` (25 por defecto) y `WA_SEND_RATE_PER_SECOND` (20 por defecto)
4. **Réplicas**: el worker es seguro con varias réplicas (BullMQ reparte trabajos y las conversaciones se procesan de una en una por `jobId`). Empieza con una y escala por cola si crece la latencia.
5. El worker se cierra de forma ordenada con `SIGTERM`: termina los trabajos en curso antes de salir.

## 4. Webhooks externos

- **Meta**: `https://TU_DOMINIO/api/webhooks/whatsapp` (ver [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md)).
- **Stripe**:
  - Si las empresas usan **su propia cuenta** (*Ajustes → Integraciones*), cada una crea en su panel de Stripe un endpoint `https://TU_DOMINIO/api/webhooks/stripe/{ID_DE_EMPRESA}` (el panel muestra la URL exacta) y guarda el secreto de firma junto a su clave.
  - Si se usa la **cuenta de plataforma**: endpoint `https://TU_DOMINIO/api/webhooks/stripe` con `STRIPE_WEBHOOK_SECRET`.
  - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.

## 5. Comprobación tras desplegar

1. `GET https://TU_DOMINIO/api/health` → `{"ok":true,"checks":{"database":"ok","redis":"ok"}}`.
2. En los logs de Railway aparece `Worker iniciado`.
3. En `/admin` las colas muestran 0 fallidos y el barrido corre cada minuto.
4. Registro → crear empresa → *Ajustes → WhatsApp* → conectar → enviar un mensaje de prueba.

## 6. CI recomendada

En cada PR, con servicios `postgres:16` (con `pgvector`) y `redis:7`:

```bash
npm ci
```

```bash
npm run typecheck && npm run lint && npm test
```

```bash
npx playwright install --with-deps chromium && npm run test:e2e
```

Aplica las migraciones a producción como paso manual o de release, antes de desplegar código que dependa de ellas.
