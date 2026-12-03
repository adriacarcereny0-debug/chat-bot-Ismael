# Despliegue: Supabase + Vercel + Railway

| Pieza | Servicio | Por qué |
| --- | --- | --- |
| Base de datos, Auth, Storage, Realtime | **Supabase** (región UE) | Postgres gestionado con RLS, copias y PITR |
| Web (panel, API, webhooks) | **Vercel** | Next.js sin servidor; los webhooks sólo persisten y encolan |
| Worker de colas | **Railway** (Docker) | Proceso persistente: BullMQ no puede vivir en funciones sin servidor |
| Redis | **Railway Redis** o cualquier Redis 6.2+ gestionado | Colas, rate limiting y locks |

Para cumplir el RGPD, usa la **misma región europea** en todo: por ejemplo Supabase `eu-west-3` (París), Vercel `cdg1` (ya configurado en `vercel.json`) y Railway `europe-west`.

## 1. Supabase

1. Crea el proyecto en región UE.
2. **Base de datos**: copia dos cadenas de conexión de *Project Settings → Database*:
   - **Directa** (puerto 5432) → migraciones y worker.
   - **Pooler en modo transacción** (`…pooler.supabase.com:6543`) → Vercel. El código desactiva las sentencias preparadas automáticamente con ese host.
3. **Migraciones** desde tu máquina o CI, con la cadena directa y **sin** `LOCAL_AUTH_STUB`:
   ```bash
   DATABASE_URL="postgres://postgres.[ref]:[pass]@db.[ref].supabase.co:5432/postgres" npm run db:migrate
   ```
   Crean las extensiones (`pgcrypto`, `pg_trgm`, `unaccent`, `vector`), las tablas, RLS, las funciones, los buckets privados de Storage (`product-media`, `chat-media`, `kb-files`, `exports`) y añaden las tablas a la publicación `supabase_realtime`.
4. **Auth**:
   - *Authentication → URL Configuration*: `Site URL` = `https://TU_DOMINIO` y en *Redirect URLs* añade `https://TU_DOMINIO/login/callback`.
   - Activa el proveedor de correo (contraseña y enlace mágico).
   - *Multi-Factor*: activa **TOTP**.
   - Configura un SMTP propio (el de Supabase tiene límites muy bajos).
5. **Claves** (*Project Settings → API*): `URL` y `anon` (públicas) y `service_role` (sólo servidor y worker).
6. **Primer superadministrador**: tras registrarte en el panel, ejecuta una vez en el editor SQL:
   ```sql
   insert into public.platform_admins(user_id) select id from auth.users where email = 'tu@empresa.com';
   ```

## 2. Vercel (web)

1. Importa el repositorio. Framework: Next.js (detectado). `vercel.json` fija la región y la duración de los webhooks.
2. Variables de entorno (*Production* y *Preview* por separado):

   | Variable | Valor |
   | --- | --- |
   | `APP_URL` | `https://TU_DOMINIO` |
   | `DATABASE_URL` | Pooler (6543) |
   | `DATABASE_POOL_MAX` | `3` (cada instancia sin servidor abre su propio pool) |
   | `REDIS_URL` | URL pública con TLS (`rediss://…`) del Redis de Railway |
   | `ENCRYPTION_KEY` | La misma que el worker |
   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | De Supabase |
   | `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_ES_CONFIG_ID` | Ver [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) |
   | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Opcionales si cada empresa guarda las suyas |
   | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Opcionales (cuenta de plataforma) |

   **Nunca** definas `DEV_AUTH_BYPASS_EMAIL` en producción: la aplicación se niega a arrancar si la ve con `NODE_ENV=production`.
3. Dominio propio con HTTPS. Las cabeceras de seguridad (HSTS, `X-Frame-Options`, etc.) ya van en `next.config.ts`.

## 3. Railway (worker + Redis)

1. Nuevo proyecto → **Redis** (plantilla oficial). Usa la URL interna para el worker y la pública con TLS para Vercel.
2. Nuevo servicio desde el repositorio. `railway.json` construye `deploy/worker.Dockerfile` y arranca `node --import tsx src/worker/index.ts`, con reinicio ante fallos.
3. Variables: las mismas que en Vercel, salvo:
   - `DATABASE_URL` con la conexión **directa** (5432) y `DATABASE_POOL_MAX=10`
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
