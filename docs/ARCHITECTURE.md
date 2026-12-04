# Arquitectura

> **Configuración actual (diciembre 2026): solo Vercel + Neon, chatbot sencillo.** Sin `REDIS_URL` no hay worker ni Railway: cada mensaje se procesa en la función del webhook (`after()`), con cerrojos y límites en Postgres y un barrido de recuperación que se lanza con los avisos de Meta y con Vercel Cron (`/api/cron`). Con `SALES_FEATURES=false` están desactivados ventas, pagos (Stripe), entregas y automatizaciones. Lo que este documento dice de Redis, Railway o Stripe aplica solo si se activan. Guía vigente: [STAGING.md](STAGING.md).


## Visión general

```
                 ┌──────────────┐  webhook firmado   ┌──────────────────────────┐
  Cliente ──WA──▶│ Meta Cloud   │───────────────────▶│ Next.js (Vercel)         │
                 │ API          │◀── Graph API ──┐   │  /api/webhooks/whatsapp  │
                 └──────────────┘                │   │  panel, acciones, API v1 │
                                                 │   └────────────┬─────────────┘
                                                 │     persiste   │ encola
                                                 │                ▼
                 ┌──────────────┐          ┌─────┴────────────────────────────┐
                 │ Neon         │◀────────▶│ Worker BullMQ (Railway)          │
                 │ Postgres+RLS │          │ webhook · media · conversation   │
                 │ + auth propio│          │ outbound · scheduler             │
                 │ Vercel Blob  │          └─────┬───────────────┬────────────┘
                 └──────────────┘                │               │
                        ▲                  ┌─────▼─────┐   ┌─────▼──────┐
                        │ sondeo 5 s       │ Anthropic │   │ Stripe     │
                     Panel (navegador)     │ / OpenAI  │   │            │
                                           └───────────┘   └────────────┘
```

- **Web (Next.js 16, App Router)**: panel, autenticación, acciones de servidor, API pública de catálogo y webhooks. Las rutas de webhook sólo verifican, persisten y encolan: responden en milisegundos.
- **Worker** (`src/worker/index.ts`): proceso persistente con cinco colas.
- **Postgres (Neon)**: fuente de verdad, incluido el esquema `auth` (usuarios, sesiones, 2FA). Archivos en **Vercel Blob** privado. Todas las tablas de negocio llevan `org_id` y RLS.
- **Redis**: colas, rate limiting, locks y antirrebote.

## Recorrido de un mensaje

1. **Recepción** (`/api/webhooks/whatsapp`): verifica `X-Hub-Signature-256` con `META_APP_SECRET` (comparación en tiempo constante) y guarda el cuerpo bruto en `webhook_events` con clave única por evento. Si Meta reenvía, se descarta. Responde 200 y encola. Si Redis no está disponible, el evento queda guardado y el barrido de un minuto lo recupera.
2. **Ingesta** (cola `webhook`): parsea mensajes, ecos de la app del móvil (coexistencia), estados, historial, cambios de cuenta y de plantillas. Crea o actualiza cliente y conversación, inserta el mensaje (único por `wa_message_id`), abre la ventana de 24 h y detecta bajas ("STOP", "baja"…).
3. **Medios** (cola `media`): descarga desde Graph, guarda en Storage (`chat-media`), transcribe audios, describe imágenes con visión y extrae texto de PDF.
4. **Antirrebote**: cada mensaje reprograma el trabajo de la conversación (`debounce` configurable). Si el cliente escribe varios mensajes seguidos, se responde una sola vez a todo.
5. **Conversación** (cola `conversation`, un trabajo por conversación a la vez):
   - detectores deterministas: enfado, petición de humano, idioma, intento de inyección, baja;
   - según el modo: **auto** responde, **copilot** crea un borrador, **manual** no hace nada;
   - el agente llama a herramientas que leen datos reales (`search_products`, `calculate_shipping`, `negotiate_price`, `create_order`…);
   - **guarda de datos**: cada importe y fecha del texto debe proceder de los resultados de herramientas (o del propio cliente). Si no, se pide al modelo una corrección; si insiste, la respuesta se sustituye por un aviso neutro y la conversación pasa a humano con prioridad alta.
6. **Envío** (cola `outbound`): troceo en mensajes naturales, comprobación de ventana de 24 h y de bajas, rate limit por número (`WA_SEND_RATE_PER_SECOND`), reintentos con backoff ante 429/5xx y sin reintento ante errores definitivos. Los mensajes en estado incierto tras un reinicio se marcan para revisión, no se reenvían a ciegas.
7. **Estados** (sent/delivered/read/failed) llegan por webhook y actualizan el mensaje. Los fallos generan aviso.

## IA

- **Proveedores intercambiables** (`src/ai/providers`): interfaz neutral (`LLMProvider`) con implementaciones de Anthropic y OpenAI. Cada empresa elige proveedor y modelo en *Asistente IA* y puede guardar su propia clave cifrada. Si no, se usa la de plataforma.
- **Prompt** (`src/ai/prompt.ts`): reglas fijas (no inventar, identificarse como asistente virtual, ofrecer humano, idioma del cliente, ventas consultivas en 14 pasos), más la configuración sin código de la empresa (tono, políticas, condiciones especiales, horario, ejemplos aprobados). El bloque fijo se cachea.
- **Herramientas** (`src/ai/tools.ts`): `search_products`, `get_product_details`, `send_product_media`, `find_alternatives`, `calculate_shipping`, `check_delivery_availability`, `negotiate_price`, `create_quote`, `create_order`, `get_order_status`, `search_knowledge`, `update_customer_profile`, `create_stock_alert`, `request_human`. Todas validan sus argumentos con zod y operan siempre en el `org_id` y cliente de la conversación: la IA no puede consultar otros clientes.
- **Negociación** (`src/domain/negotiation/engine.ts`): motor determinista. Escalones por cantidad, packs, descuento global y por producto, precio mínimo privado y número máximo de concesiones. Lo que excede el margen crea una `discount_request` para aprobación humana. La IA sólo comunica lo que el motor devuelve.
- **Conocimiento (RAG)**: documentos autorizados en `kb_documents`, troceados en `kb_chunks` con embeddings (`pgvector`). Búsqueda híbrida: texto completo en español + similitud vectorial, fusionadas por RRF. Sin clave de embeddings funciona sólo con texto completo.
- **Resúmenes**: las conversaciones largas se resumen periódicamente para acotar el contexto.

## Modelo de datos (resumen)

| Área | Tablas |
| --- | --- |
| Multiempresa | `organizations`, `memberships`, `invitations`, `profiles`, `platform_admins`, `plans`, `subscriptions`, `org_counters` |
| Integraciones | `whatsapp_accounts`, `integration_credentials` (cifradas), `api_keys` (hash), `message_templates` |
| Catálogo | `categories`, `products`, `product_private` (márgenes, mínimo y coste; nunca expuesto a la IA ni a roles sin permiso), `product_variants`, `product_media`, `product_relations`, `promotions`, `stock_alerts`, `reservations` |
| Conversaciones | `customers`, `customer_notes`, `customer_addresses`, `consents`, `conversations`, `messages`, `ai_drafts`, `quick_replies`, `webhook_events` |
| Ventas | `quotes`, `quote_items`, `orders`, `order_items`, `order_events`, `payments`, `invoices`, `returns`, `discount_requests` |
| Logística | `shipping_zones`, `delivery_slots` |
| IA | `ai_settings`, `negotiation_settings`, `kb_documents`, `kb_chunks` |
| Operación | `automations`, `automation_runs`, `notifications`, `audit_logs`, `usage_events` |

Migraciones: `db/migrations/*.sql` (núcleo, seguridad/RLS, funciones, extras, auth). Se aplican con `npm run db:migrate` y quedan registradas en `public._migrations`.

## Multiempresa

- Cada fila de negocio lleva `org_id`. Las consultas del servidor filtran siempre por la empresa de la sesión, y además RLS (`is_org_member`, `has_org_role`) añade una segunda barrera en la propia base de datos (probada con el rol `authenticated`).
- Roles: `owner > admin > manager > agent > viewer`. Se comprueban en servidor en cada página (`requirePage`) y acción (`requireAction`). La interfaz sólo oculta lo que el servidor ya impide.
- Superadministración (`/admin`): estado de las empresas, colas, salud y tarifas de WhatsApp por empresa. Requiere `platform_admins` y 2FA.
- Facturación SaaS: tablas `plans` y `subscriptions` preparadas. El cobro a las empresas no está implementado (no era prioritario).

## Colas y tareas programadas

| Cola | Qué hace | Reintentos |
| --- | --- | --- |
| `webhook` | Ingesta de eventos de Meta | 5, exponencial |
| `media` | Descarga, transcripción, visión | 5, exponencial |
| `conversation` | Motor de IA (antirrebote, un trabajo por conversación) | 4, exponencial; al agotarse, traspaso a humano |
| `outbound` | Envíos ordenados con rate limit | 8, exponencial |
| `scheduler` | `sweep` (1 min), `automations` (5 min), `summaries` (15 min), `templates` (6 h), `retention` (03:30 diario) | — |
