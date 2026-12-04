# MuebleBot

Asistente comercial con IA para tiendas de muebles sobre la **API oficial de WhatsApp Business Cloud** (Meta), con panel de gestión completo y arquitectura multiempresa preparada para venderse como SaaS.

- **Atiende por WhatsApp** en el idioma del cliente: texto, audios (transcritos), fotos (interpretadas), documentos, ubicaciones y respuestas a anuncios.
- **No inventa nada**: precios, stock, descuentos, portes y plazos se leen siempre del catálogo y la logística. El backend valida cada importe que la IA escribe.
- **Vende**: recomienda, compara, calcula portes y montaje, negocia dentro de los márgenes privados, genera presupuestos y pedidos, envía enlaces de pago de Stripe y emite la factura.
- **Trabaja con personas**: modos automático, copiloto (borradores aprobables) y manual, con traspaso por enfado, petición expresa, descuentos fuera de margen o error de la IA. Convive con la app WhatsApp Business del móvil (coexistencia).
- **Panel**: bandeja tipo helpdesk, CRM con kanban, catálogo con importación CSV/Excel y API, ventas (pedidos, presupuestos, descuentos, devoluciones, facturas), asistente IA y base de conocimiento (RAG), automatizaciones visuales, entregas y franjas, avisos, ajustes, seguridad (2FA, auditoría) y superadministración.

## Requisitos

- Node.js 22+
- PostgreSQL 15+ (Neon en staging y producción)
- Redis 6.2+ (BullMQ)

## Puesta en marcha local

```bash
npm install
```

```bash
cp .env.example .env.local
```

Rellena al menos `DATABASE_URL`, `REDIS_URL` y `ENCRYPTION_KEY` (`openssl rand -base64 32`). Para no tener que registrarte en local puedes añadir `DEV_AUTH_BYPASS_EMAIL=tu@email.local` (acceso de desarrollo, bloqueado en producción); si no, crea una cuenta en `/signup`.

```bash
npm run db:migrate
```

```bash
npm run db:seed-demo
```

```bash
npm run dev
```

```bash
npm run worker:dev
```

El panel queda en http://localhost:3000. El worker procesa webhooks, IA, medios, envíos y tareas programadas: sin él los mensajes se reciben pero no se contestan.

Las migraciones crean también el esquema `auth` (usuarios, sesiones y 2FA de la propia app). Los datos de `db:seed-demo` son de demostración y el script se niega a ejecutarse con `NODE_ENV=production`.

## Pruebas

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm test
```

```bash
npm run test:e2e
```

- **Unitarias e integración** (Vitest, 78 pruebas): negociación, precios, portes, detectores de enfado/idioma/inyección, pipeline completo de WhatsApp con Graph API simulada, idempotencia, ventana de 24 h, automatizaciones, pagos. Crean y destruyen la base de datos `mb_test`.
- **E2E** (Playwright, 13 pruebas): servidor real + worker + base de datos `mb_e2e` desechable. Cubren webhooks firmados, el flujo mensaje → worker → bandeja → traspaso, el panel y la vista móvil. Si el navegador está instalado fuera de Playwright, usa `CHROMIUM_PATH=/ruta/a/chromium`.

Variables opcionales: `TEST_ADMIN_DATABASE_URL` (por defecto `postgres://postgres:postgres@localhost:5432/postgres`) y `TEST_REDIS_URL`.

## Documentación

| Documento | Contenido |
| --- | --- |
| [docs/PLAN.md](docs/PLAN.md) | Plan técnico, decisiones y análisis de costes |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Arquitectura, flujo de mensajes, modelo de datos y módulos |
| [docs/WHATSAPP_SETUP.md](docs/WHATSAPP_SETUP.md) | App de Meta, Embedded Signup, webhooks, coexistencia y plantillas |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Despliegue en Vercel (+ Neon y Blob) + Railway |
| [docs/SECURITY.md](docs/SECURITY.md) | Seguridad, RGPD y retención |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Copias de seguridad, restauración, monitorización y resolución de incidencias |
| [docs/STAGING.md](docs/STAGING.md) | **Staging paso a paso** (Neon, Blob, Railway, Vercel, Meta, Stripe, IA) y plan de validación real |
| [docs/CHECKLIST.md](docs/CHECKLIST.md) | **Lista de entrega**: implementado · probado con servicios reales · pendiente · acciones tuyas |
| [docs/PENDING.md](docs/PENDING.md) | **Lo que queda por validar con credenciales y permisos externos** |

## Estructura

```
src/
  app/            Rutas Next.js (panel, auth, API, webhooks, impresión)
  components/     UI del panel
  ai/             Proveedores (Anthropic/OpenAI), prompt, herramientas, medios
  domain/         Reglas de negocio puras: catálogo, negociación, ventas, logística, traspaso, automatizaciones
  server/         Acciones de servidor, consultas, procesadores, auditoría, notificaciones
  whatsapp/       Cliente Graph API, parser de webhooks, ventana de 24 h
  payments/       Stripe
  queue/ worker/  Colas BullMQ y worker persistente
db/migrations/         Esquema, RLS, funciones, auth
tests/                 unit, integration, e2e
deploy/                Dockerfile del worker
```
