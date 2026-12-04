# Staging: entorno de pruebas real (solo Vercel + Neon)

Configuración actual: **chatbot sencillo**. Todo corre en **Vercel** (panel, webhook de WhatsApp, IA y envíos) con la base de datos en **Neon** y los archivos en **Vercel Blob**. No hay Redis, ni worker aparte (Railway), ni pagos (Stripe).

- El asistente responde dudas sobre productos, precios, stock, fotos, horario y políticas, y **pasa a una persona** lo que sea comprar, presupuestos, descuentos o entregas.
- `SALES_FEATURES=false` oculta y bloquea ventas, pagos, entregas y automatizaciones (el código sigue ahí por si algún día se quieren activar).
- Sin `REDIS_URL`, cada mensaje se procesa dentro de la propia función del webhook, después de responder a Meta. Si algo se corta, el barrido de recuperación lo reanuda: se lanza con cada aviso de Meta (como mucho una vez por minuto) y con **Vercel Cron** una vez al día.
- El panel muestra una franja «STAGING» y las empresas nuevas empiezan en **modo prueba**: la IA trabaja, pero solo envía a los números de prueba que indiques.

> Las claves **nunca** se comparten por chat ni se suben al repositorio. Se pegan directamente en el panel de variables de Vercel o en *Ajustes → Integraciones* (se guardan cifradas con AES-256-GCM).

---

## 1. Lo que ya está hecho

| Pieza | Estado |
| --- | --- |
| Proyecto Vercel `mueblebot-staging` (equipo *adriaprojects*, región `fra1`) | ✅ <https://mueblebot-staging-adriaprojects.vercel.app> |
| Neon (base de datos, Frankfurt) conectada a Vercel | ✅ migraciones aplicadas (7) |
| Vercel Blob privado (fotos, audios, documentos) | ✅ conectado (falta la prueba real de subida) |
| Variables `APP_ENV`, `APP_URL`, `ENCRYPTION_KEY`, `META_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_VERSION`, `CRON_SECRET`, `SALES_FEATURES=false` | ✅ |
| Cron diario `/api/cron` (vercel.json) | ✅ |
| Usuario administrador de la plataforma | ✅ (falta activar la verificación en dos pasos) |

## 2. Lo que falta (en este orden)

### 2.1 Verificación en dos pasos (tú, 2 minutos)

Panel → *Ajustes → Seguridad* → escanea el QR con Google Authenticator (o similar) y escribe el código. `/admin` la exige.

### 2.2 App de Meta / WhatsApp (modo desarrollo, gratis)

Meta da un **número de prueba gratuito** que puede escribir a hasta 5 números verificados.

1. <https://developers.facebook.com/apps> → **Create app** → caso de uso **Connect with customers through WhatsApp** (o tipo *Business*) → vincúlala a tu Business portfolio.
2. **WhatsApp → API Setup**: anota el *Phone number ID* y el *WhatsApp Business Account ID* del número de prueba. En **To → Manage phone number list** añade tu móvil (recibirás un código).
3. **App settings → Basic**: copia *App ID* y *App secret*. En Vercel → *Settings → Environment Variables* crea, para los 3 entornos: `META_APP_ID`, `NEXT_PUBLIC_META_APP_ID` (ambos con el App ID) y `META_APP_SECRET`. Después **Deployments → ⋯ → Redeploy**. Sin `META_APP_SECRET` la app rechaza todos los avisos de Meta.
4. Token permanente: <https://business.facebook.com/settings> → **Users → System users → Add** (rol *Admin*) → **Assign assets** (la app y la cuenta de WhatsApp, control total) → **Generate new token** con `whatsapp_business_messaging`, `whatsapp_business_management` y `business_management`, caducidad **Never**.
5. Panel → *Ajustes → WhatsApp → Conexión manual* → WABA ID, Phone number ID y el token → enviar. El panel comprueba el token con Meta antes de guardarlo (cifrado).
6. **WhatsApp → Configuration → Webhook → Edit**: *Callback URL* `https://mueblebot-staging-adriaprojects.vercel.app/api/webhooks/whatsapp`, *Verify token* = el `META_WEBHOOK_VERIFY_TOKEN` de Vercel → **Verify and save** → en *Webhook fields* suscribe `messages`.
7. Panel → *Ajustes → Seguridad comercial* → añade tu móvil a los números de prueba (formato `34XXXXXXXXX`).

El aviso «Registro insertado no disponible» en *Ajustes → WhatsApp* es normal: el registro automático (Embedded Signup) necesita una configuración que Meta solo da con la empresa verificada. Para pruebas y para un solo cliente basta la conexión manual.

### 2.3 Clave de IA (la conecta el cliente o tú)

Panel → *Ajustes → Integraciones* → **Anthropic (Claude)**: clave de <https://console.anthropic.com> (requiere saldo de pago; pon un límite mensual bajo en *Settings → Limits*). **OpenAI** es opcional: solo hace falta para transcribir notas de voz y la búsqueda semántica. Sin clave de IA solo funcionan las respuestas directas (saludo, horario, dirección, preguntas frecuentes).

## 3. Comprobaciones

- `https://mueblebot-staging-adriaprojects.vercel.app/api/health` → `{"ok":true,"checks":{"database":"ok","queue":"vercel"}}`.
- *Plataforma* (`/admin`) → sección «Colas»: avisos de Meta y mensajes pendientes (deben quedarse en 0).
- Opcional, desde tu máquina con `.env.staging` (nunca en el repositorio): `npx tsx --env-file=.env.staging scripts/verify-integrations.ts`.

## 4. Plan de validación con servicios reales

En la empresa de staging, con **modo prueba activo** y tu móvil en los números de prueba. Marca cada fila en [CHECKLIST.md](CHECKLIST.md) solo cuando la hayas visto funcionar.

| # | Prueba | Cómo | Resultado esperado |
| --- | --- | --- | --- |
| 1 | Recepción | Escribe «hola» desde tu móvil al número de prueba | Aparece en la bandeja en pocos segundos |
| 2 | Envío | — | Recibes el saludo del asistente |
| 3 | Fotos | «¿tenéis canapés de 150? mándame fotos» | Recibes las imágenes del catálogo |
| 4 | Recomendación | «busco un sofá gris de 3 plazas por menos de 600 €» | Propone productos reales con precio y stock de la BD |
| 5 | Compra | «lo quiero, ¿cómo lo pago?» | Te dice que un compañero te lo gestiona y la conversación aparece en la bandeja como pendiente |
| 6 | Intervención | Responde desde el panel | La IA deja de responder en esa conversación |
| 7 | Baja | Escribe «baja» | Confirmación de baja y ningún mensaje automático posterior |
| 8 | Parada de emergencia | Pulsa *Parada de emergencia* y escribe | No llega ninguna respuesta automática |
| 9 | Modo prueba | Escribe desde un número **no** autorizado | La respuesta aparece como «Simulado»; a ese número no le llega nada |

## 5. Opcional: volumen alto

Si algún día hay muchas conversaciones simultáneas, se puede añadir Redis + worker (`REDIS_URL`, `npm run worker`, ver [DEPLOYMENT.md](DEPLOYMENT.md)). No hace falta para un cliente.

## 6. Paso a producción

Mismos pasos con recursos **nuevos** (`APP_ENV=production`, otra base de datos Neon, otro `ENCRYPTION_KEY`, app de Meta en modo *Live* con verificación de empresa y el número real de la tienda).
