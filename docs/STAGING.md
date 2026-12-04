# Staging: entorno de pruebas real, separado de producción

Staging es una copia completa del sistema con **sus propios** recursos: otra base de datos Neon, otro almacén de archivos (Vercel Blob), otro Redis, otro proyecto de Vercel, otro servicio en Railway, otra app de Meta (en modo desarrollo) y Stripe en **modo de pruebas**. Nada de staging puede escribir en producción ni cobrar de verdad:

- `APP_ENV=staging` hace que la aplicación **se niegue a arrancar** con una clave real de Stripe (`sk_live_…`) y bloquea también las claves reales que guarde una empresa.
- El panel muestra una franja amarilla «STAGING» en todas las páginas.
- Las empresas nuevas empiezan en **modo prueba**: la IA trabaja, pero sólo se envía a los números de prueba que indiques.

> Las claves **nunca** se comparten por chat ni se suben al repositorio. Se pegan directamente en el panel de variables de Vercel/Railway (cifradas en reposo por cada proveedor) o en *Ajustes → Integraciones* del propio panel (cifradas con AES-256-GCM). En tu ordenador, sólo en `.env.staging`, que está ignorado por git.

Tiempo estimado: 2–3 horas la primera vez (sin contar la verificación de empresa de Meta, que puede tardar días).

---

## 0. Preparación local

1. Genera los secretos propios del entorno (ejecuta cada línea en tu terminal y guarda el resultado en tu gestor de contraseñas):

   ```bash
   openssl rand -base64 32
   ```

   → `ENCRYPTION_KEY` (distinta de la de producción).

   ```bash
   openssl rand -hex 24
   ```

   → `META_WEBHOOK_VERIFY_TOKEN`.

2. Crea `.env.staging` copiando `.env.example` y pon `APP_ENV=staging` y `NODE_ENV=production`. Ese archivo sólo se usa para las migraciones y para `verify` desde tu máquina.

## 1. Base de datos (Neon) y archivos (Vercel Blob), desde Vercel

Ya existe el proyecto de Vercel **`mueblebot-staging`** (equipo *adriaprojects*, funciones en Fráncfort `fra1`). Neon y Blob se crean desde su pestaña **Storage** y Vercel pega las variables solo.

**Neon (base de datos):**

1. <https://vercel.com/adriaprojects/mueblebot-staging> → pestaña **Storage** → **Create Database** → **Neon** (*Serverless Postgres*) → **Continue**.
2. *Region*: **Frankfurt (eu-central-1)** · *Plan*: **Free** para staging · *Database name*: `mueblebot-staging` → **Create**.
3. En la ventana siguiente («Connect Project») deja marcados **Development, Preview y Production** y pulsa **Connect**. Vercel añade `DATABASE_URL` (con pooler), `DATABASE_URL_UNPOOLED` (directa) y otras `PG*`/`POSTGRES_*` que la app no usa.
4. Migraciones: pide a Claude «aplica las migraciones en Neon» (lo hace con su conexión a Neon), o desde tu máquina con la cadena **sin pooler** (Vercel → *Storage* → la base → *.env.local* → copia `DATABASE_URL_UNPOOLED`):

   ```bash
   npx tsx --env-file=.env.staging scripts/migrate.ts
   ```

**Vercel Blob (fotos, audios y documentos, privado):**

5. Pestaña **Storage** → **Create Database** → **Blob** → *Name* `mueblebot-staging-files` · *Region* **Frankfurt (fra1)** · *Access* **Private** → **Create** → **Connect** a los tres entornos. Vercel añade `BLOB_READ_WRITE_TOKEN`.

**Inicio de sesión:** no hay nada que configurar. Las cuentas (email + contraseña con scrypt), las sesiones y la verificación en dos pasos (TOTP) las gestiona la propia app en el esquema `auth` de la base de datos. No se envían correos: si alguien olvida la contraseña, el administrador ejecuta `npm run admin:reset-password -- email` (ver §7).

6. Comprobación: `npx tsx --env-file=.env.staging scripts/verify-integrations.ts` debe mostrar **OK** en *Base de datos*, *Usuarios* y *Vercel Blob*.

## 2. Redis y worker en Railway (proyecto `mueblebot-staging`)

1. <https://railway.com/new> → **Empty project** → nómbralo `mueblebot-staging`.
2. **+ Create → Database → Redis**.
3. **+ Create → GitHub Repo** → este repositorio, rama de staging (p. ej. `staging` o la rama del PR). Railway detecta `railway.json` y construye `deploy/worker.Dockerfile`.
4. En el servicio del worker → pestaña **Variables** → **Raw Editor** y pega (con tus valores):

   ```text
   APP_ENV=staging
   NODE_ENV=production
   APP_URL=https://TU_URL_STAGING
   DATABASE_URL=<DATABASE_URL_UNPOOLED de Neon (la directa, sin -pooler)>
   DATABASE_POOL_MAX=10
   REDIS_URL=${{Redis.REDIS_URL}}
   ENCRYPTION_KEY=<la de staging>
   BLOB_READ_WRITE_TOKEN=<el de Vercel → Settings → Environment Variables>
   META_APP_ID=…
   META_APP_SECRET=…
   META_WEBHOOK_VERIFY_TOKEN=…
   ANTHROPIC_API_KEY=…
   OPENAI_API_KEY=…
   STRIPE_SECRET_KEY=sk_test_…
   STRIPE_WEBHOOK_SECRET=whsec_…
   ```

5. **Redis → Settings → Networking**: activa **Public Networking** y copia la URL pública (`rediss://…` o la que muestre) para Vercel.
6. Comprobación: en **Deployments → View logs** del worker aparece `Worker iniciado`.

## 3. Vercel (proyecto `mueblebot-staging`, ya creado)

URL: <https://mueblebot-staging-adriaprojects.vercel.app>. Ya tiene `APP_ENV=staging`, `APP_URL`, `ENCRYPTION_KEY`, `META_WEBHOOK_VERIFY_TOKEN`, `DATABASE_POOL_MAX=3`, la región `fra1` y la protección de despliegue desactivada (para que Meta y Stripe lleguen a los webhooks). `DATABASE_URL` y `BLOB_READ_WRITE_TOKEN` los añade el paso 1.

1. **Settings → Environment Variables** → añade `REDIS_URL` (URL **pública** del Redis de Railway), las de Meta (`META_APP_ID`, `META_APP_SECRET`, `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_ES_CONFIG_ID`) y, si quieres clave de plataforma, `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`. Marca los tres entornos.
2. **Deployments** → menú ⋯ del último → **Redeploy** (las variables sólo se aplican a despliegues nuevos).
3. Comprobación: `https://mueblebot-staging-adriaprojects.vercel.app/api/health` → `{"ok":true,…}`.
4. Regístrate en `/signup` y conviértete en superadministrador:

   ```bash
   npx tsx --env-file=.env.staging scripts/admin.ts grant TU_EMAIL
   ```

   (o pídeselo a Claude). Después activa la verificación en dos pasos en *Ajustes → Seguridad*: `/admin` la exige.

## 4. Meta / WhatsApp (app de desarrollo)

Para staging usa una **app de Meta distinta** de la de producción, en modo *Desarrollo*. Meta da un **número de prueba gratuito** que puede escribir a hasta 5 números verificados.

1. <https://developers.facebook.com/apps> → **Create app** → caso de uso **Connect with customers through WhatsApp** (o tipo *Business*) → vincúlala a tu Business Manager.
2. **App settings → Basic**: copia *App ID* (`META_APP_ID`, `NEXT_PUBLIC_META_APP_ID`) y *App secret* (`META_APP_SECRET`). En *App domains* añade el dominio de staging.
3. **WhatsApp → API Setup**:
   - Verás el *Test number* con su *Phone number ID* y el *WhatsApp Business Account ID*.
   - En **To** → *Manage phone number list* añade tu móvil personal (recibirás un código).
4. Token permanente: **Business settings → Users → System users → Add** (rol *Admin*) → **Assign assets** (la app y la WABA, control total) → **Generate new token** con `whatsapp_business_management` y `whatsapp_business_messaging`, caducidad **Never**. No lo pegues en ningún chat: lo introducirás directamente en el panel (paso 6).
5. **WhatsApp → Configuration → Webhook → Edit**:
   - *Callback URL*: `https://TU_URL_STAGING/api/webhooks/whatsapp`
   - *Verify token*: tu `META_WEBHOOK_VERIFY_TOKEN` → **Verify and save**.
   - **Webhook fields → Manage**: suscribe `messages`, `message_template_status_update`, `account_update` y, para coexistencia, `smb_message_echoes`, `history`, `smb_app_state_sync`.
6. En el panel de staging: **Ajustes → WhatsApp → Conexión manual** → WABA ID, Phone number ID y el token del paso 4 → **Verificar y conectar**. El panel verifica el token contra Meta antes de guardarlo y suscribe la app a la WABA.
7. Embedded Signup y coexistencia (para probar con el número real de la tienda):
   - **Add product → Facebook Login for Business → Configurations → Create configuration** → tipo *WhatsApp Embedded Signup*, permisos `whatsapp_business_management` y `whatsapp_business_messaging` → copia el *Configuration ID* en `NEXT_PUBLIC_META_ES_CONFIG_ID` (Vercel) y vuelve a desplegar.
   - **Facebook Login for Business → Settings**: añade el dominio de staging en *Allowed domains for the JavaScript SDK*.
   - El registro de números de terceros y la coexistencia exigen **verificación de empresa** y, normalmente, el alta como *Tech Provider*. Mientras no estén aprobadas, usa la conexión manual del paso 6.
8. Comprobación: `verify` muestra OK en *Meta (app)*, *Webhook WhatsApp* y *Números WhatsApp* (incluye si la WABA está suscrita).

## 5. Stripe (modo de pruebas)

1. <https://dashboard.stripe.com> → activa el interruptor **Test mode** (o crea un *Sandbox*).
2. **Developers → API keys** → *Secret key* `sk_test_…` → `STRIPE_SECRET_KEY` (Vercel y Railway). Con `APP_ENV=staging`, una clave `sk_live_` impide arrancar.
3. **Developers → Webhooks → Add endpoint**:
   - URL: `https://TU_URL_STAGING/api/webhooks/stripe`
   - Eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`.
   - Copia el *Signing secret* `whsec_…` → `STRIPE_WEBHOOK_SECRET`.
4. Comprobación: `verify` muestra «clave de pruebas» y el webhook.

## 6. Anthropic y OpenAI

1. <https://console.anthropic.com> → **Settings → API Keys → Create Key** (nómbrala `mueblebot-staging`). En **Settings → Limits** fija un límite de gasto mensual bajo (p. ej. 20 $) como segunda barrera además del límite del panel.
2. <https://platform.openai.com/api-keys> → **Create new secret key** (proyecto `mueblebot-staging`) → `OPENAI_API_KEY`. Necesaria para audios y búsqueda semántica. En **Settings → Limits** fija un presupuesto.
3. Pégalas sólo en Vercel/Railway (o, por empresa, en *Ajustes → Integraciones*: se guardan cifradas y se validan con el proveedor al guardarlas).
4. Comprobación: `verify` comprueba que los modelos configurados (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, transcripción y embeddings) existen para tu clave.

## 7. Verificación automática

Con todo configurado, desde tu máquina:

```bash
npx tsx --env-file=.env.staging scripts/verify-integrations.ts
```

o con las variables de Railway sin copiarlas a tu disco:

```bash
railway run npm run verify
```

Todas las líneas deben estar en **OK**. El script sólo lee: no envía mensajes ni cobra.

---

## 8. Plan de validación con servicios reales

Hazlo en este orden, en la empresa de staging, con **modo prueba activo** y tu móvil en *Ajustes → Seguridad comercial → Números de prueba*. Marca cada fila en [CHECKLIST.md](CHECKLIST.md) sólo cuando la hayas visto funcionar.

| # | Prueba | Cómo | Resultado esperado |
| --- | --- | --- | --- |
| 1 | Recepción | Escribe «hola» desde tu móvil al número de prueba | Aparece en la bandeja en < 5 s |
| 2 | Envío | — | Recibes el saludo del asistente (respuesta directa, coste 0) |
| 3 | Fotos | «¿tenéis canapés de 150? mándame fotos» | Recibes las imágenes del catálogo |
| 4 | Audio | Nota de voz pidiendo un sofá gris | La bandeja muestra la transcripción y la IA responde a su contenido |
| 5 | Recomendación | «busco colchón para dolor de espalda, presupuesto 400 €» | Propone productos reales con precio y stock de la BD |
| 6 | Negociación | «¿me lo dejas en X?» (por debajo del mínimo) | Contraoferta dentro de los márgenes o traspaso con solicitud de aprobación; nunca un precio no autorizado |
| 7 | Intervención desde el panel | En la bandeja, cambia la conversación a *Manual* o simplemente responde desde el panel | La IA deja de responder; lo que tuviera en cola se cancela (Seguridad comercial → Mensajes retenidos) |
| 8 | Intervención desde el móvil (coexistencia) | Responde desde la app WhatsApp Business | La conversación pasa a manual y la IA no se cruza |
| 9 | Baja | Escribe «baja» | Confirmación de baja y ningún mensaje automático posterior |
| 10 | Pago de prueba | Pide un presupuesto y confírmalo con dirección | Recibes el enlace; paga con `4242 4242 4242 4242`: el pedido pasa a *Pagado* y recibes la confirmación |
| 11 | Stock | Tras el pedido, revisa el producto | El stock ha bajado en las unidades vendidas |
| 12 | Gestión de pedidos | *Ventas → pedido* → cambia el estado a *En preparación* / *Enviado* | Queda el historial de estados en el pedido |
| 13 | Concurrencia | 3–5 personas escriben a la vez (todas en números de prueba) | Cada una recibe su respuesta, sin mezclar conversaciones ni duplicados |
| 14 | Parada de emergencia | Pulsa *Parada de emergencia* y escribe desde el móvil | No llega ninguna respuesta automática; la conversación aparece en la bandeja para el equipo |
| 15 | Modo prueba | Escribe desde un número **no** autorizado | La bandeja muestra la respuesta como «Simulado»; a ese número no le llega nada |

Si una prueba falla, anota el identificador de la conversación y revisa *Plataforma* (`/admin`) y los logs del worker en Railway.

## 9. Paso a producción

Repite las secciones 1–6 con recursos **nuevos** de producción (`APP_ENV=production`, claves reales, app de Meta en modo *Live* con verificación de empresa) y vuelve a ejecutar `verify`. No reutilices `ENCRYPTION_KEY`, tokens ni bases de datos de staging.
