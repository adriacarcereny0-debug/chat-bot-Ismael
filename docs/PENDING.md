# Pendiente de validar con credenciales y permisos externos

> **Configuración actual (diciembre 2026): solo Vercel + Neon, chatbot sencillo.** Sin `REDIS_URL` no hay worker ni Railway: cada mensaje se procesa en la función del webhook (`after()`), con cerrojos y límites en Postgres y un barrido de recuperación que se lanza con los avisos de Meta y con Vercel Cron (`/api/cron`). Con `SALES_FEATURES=false` están desactivados ventas, pagos (Stripe), entregas y automatizaciones. Lo que este documento dice de Redis, Railway o Stripe aplica solo si se activan. Guía vigente: [STAGING.md](STAGING.md).


> Cómo montar el entorno de pruebas real y en qué orden validar cada punto: [STAGING.md](STAGING.md). Estado global de la entrega: [CHECKLIST.md](CHECKLIST.md). `npm run verify` comprueba automáticamente (sólo lecturas) cada integración configurada.

Todo lo siguiente está **implementado** y cubierto por pruebas con servicios simulados (Graph API, Stripe y modelos de IA falsos) o por e2e locales. **No se ha podido comprobar contra los servicios reales** porque requiere cuentas, claves o aprobaciones que no están disponibles en el entorno de desarrollo. Hasta completarlo, trata cada punto como *no validado en producción*.

## Meta / WhatsApp

| # | Qué | Qué hace falta | Cómo validarlo |
| --- | --- | --- | --- |
| 1 | App de Meta, verificación de empresa y acceso avanzado (`whatsapp_business_management`, `whatsapp_business_messaging`) | Business Manager verificado y revisión de app o alta como Tech Provider | Estado *Acceso avanzado* en el panel de la app |
| 2 | **Embedded Signup** (`NEXT_PUBLIC_META_ES_CONFIG_ID`) | Configuración de *Inicio de sesión con Facebook para empresas* y dominio del panel autorizado en el SDK | *Ajustes → WhatsApp → Conectar con Meta* con un número real: el estado debe quedar «Conectado» |
| 3 | Intercambio del código por token (`/oauth/access_token`) | `META_APP_ID` y `META_APP_SECRET` reales | Mismo flujo del punto 2. El token cifrado queda guardado. |
| 4 | Webhook (`META_WEBHOOK_VERIFY_TOKEN`, firma con `META_APP_SECRET`) | URL pública con HTTPS | Botón *Verificar y guardar* en Meta; enviar un WhatsApp y verlo en la bandeja |
| 5 | **Coexistencia** (ecos, sincronización de historial y contactos) | Número activo en la app WhatsApp Business del móvil y configuración con alta de números de la app | Conectar con la opción de coexistencia; responder desde el móvil y comprobar que la conversación pasa a manual |
| 6 | Registro del número con PIN (sin coexistencia) | Número nuevo o migrado | El número aparece como *Connected* en WhatsApp Manager |
| 7 | Envío de medios (fotos y vídeos del catálogo por URL firmada) | Vercel Blob con URL firmada accesible para Meta | Pedir a la IA «mándame fotos» de un producto con imágenes |
| 8 | Descarga de medios entrantes, transcripción e imagen | Token real + `OPENAI_API_KEY` (transcripción) + clave de un modelo con visión | Enviar una nota de voz y una foto: transcripción y descripción visibles en la bandeja |
| 9 | **Plantillas**: sincronización, estados y envío fuera de ventana | Plantillas creadas y **aprobadas** por Meta | *Sincronizar plantillas*; enviar una plantilla desde una conversación con la ventana cerrada |
| 10 | Calidad, límite de mensajería y cambios de cuenta (`account_update`) | Cuenta real con historial | *Comprobar estado* en *Ajustes → WhatsApp* |
| 11 | Tarifas de WhatsApp por país | Tabla de precios vigente de Meta | Configurarlas en `/admin` y contrastar el gasto estimado con la factura de Meta del primer mes |

## IA

| # | Qué | Qué hace falta | Cómo validarlo |
| --- | --- | --- | --- |
| 12 | Respuestas reales con Anthropic | `ANTHROPIC_API_KEY` (plataforma) o clave de la empresa en *Integraciones* | Conversación de prueba completa: búsqueda, portes, negociación, presupuesto y pedido |
| 13 | Proveedor alternativo OpenAI | `OPENAI_API_KEY` | Cambiar el proveedor en *Asistente IA* y repetir la prueba |
| 14 | Embeddings de la base de conocimiento | `OPENAI_API_KEY` | *Base de conocimiento → Reindexar todo* y el probador de búsqueda |
| 15 | Calidad comercial de las respuestas | Catálogo real y políticas de la tienda | Una o dos semanas en **modo copiloto**: aprobar o corregir borradores. Los aprobados se guardan como ejemplos. Después, pasar a automático. |
| 16 | Tarifas por token | Precios vigentes de cada proveedor | Revisar `src/server/usage.ts` contra la página de precios y la factura |
| 16b | Disponibilidad de los modelos de cada nivel (`claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`) | Clave de Anthropic | `npm run verify` consulta cada modelo con tu clave |
| 16c | Calidad del enrutado de modelos | Conversaciones reales | Revisar *Uso y límites → Respuestas por nivel* y una muestra de conversaciones de cada nivel; ajustar modelos o desactivar el enrutado si un nivel se queda corto |

## Pagos (Stripe)

| # | Qué | Qué hace falta | Cómo validarlo |
| --- | --- | --- | --- |
| 17 | Enlaces de pago (Checkout) | Clave secreta de Stripe de la tienda (*Integraciones*) o `STRIPE_SECRET_KEY` | Enviar un enlace desde un pedido y pagar en **modo prueba** con la tarjeta `4242 4242 4242 4242` |
| 18 | Webhook de Stripe | Endpoint `…/api/webhooks/stripe/{org}` (o el de plataforma) con su secreto de firma | Tras el pago de prueba, el pedido pasa a *Pagado*, se emite la factura y el cliente recibe la confirmación por WhatsApp |
| 19 | Métodos de pago locales | Activarlos en el panel de Stripe | El Checkout muestra los métodos activados en la cuenta |

## Base de datos, archivos e inicio de sesión

| # | Qué | Qué hace falta | Cómo validarlo |
| --- | --- | --- | --- |
| 20 | Migraciones sobre Neon real | Base Neon conectada en Vercel | `npm run db:migrate` sin errores y `npm run verify` en OK |
| 21 | Inicio de sesión propio (alta, entrada, bloqueo, cierre) | Nada externo | Probado en local con navegador real. En staging: registrarse, salir y volver a entrar |
| 22 | **2FA TOTP** | Nada externo | Probado en local con navegador real. En staging: activarla con el móvil y volver a entrar con el código |
| 22b | Verificación del email y recuperación de contraseña por correo | Proveedor de correo (p. ej. Resend) y su clave | Hoy no existen: el administrador restablece con `npm run admin:reset-password` |
| 23 | Archivos privados y URL firmadas (Vercel Blob) | `BLOB_READ_WRITE_TOKEN` | Subir fotos de producto y documentos; que Meta descargue una foto enviada |
| 24 | Bandeja «en directo» | Nada | Se actualiza sola cada 5 s y al volver a la pestaña (sondeo, sin servicio de tiempo real) |
| 25 | Políticas RLS | — | Probadas como rol `authenticated` en las pruebas; la app se conecta como propietaria y filtra por empresa en cada consulta |

## Despliegue

| # | Qué | Cómo validarlo |
| --- | --- | --- |
| 26 | Vercel + Railway + Redis gestionado | `/api/health` en verde, «Worker iniciado» en los logs y colas sin fallos en `/admin` |
| 27 | Copias y restauración | Ensayo de restauración según [OPERATIONS.md](OPERATIONS.md) en un proyecto aparte |

## Requisitos legales del negocio (fuera del código)

- Política de privacidad y aviso en el perfil de WhatsApp.
- DPA firmados con todos los proveedores.
- Registro de actividades de tratamiento.
- Revisión de los textos de las plantillas de marketing y de la base legitimadora de los seguimientos.
- Facturación oficial (Verifactu o TicketBAI) desde el software homologado de la tienda si le aplica. Ver [PLAN.md](PLAN.md).
