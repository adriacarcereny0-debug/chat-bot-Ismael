# Lista de comprobación de entrega

Estados:

- **Implementado**: el código existe y lo cubren pruebas automáticas, con servicios externos simulados (Graph API, Stripe y modelos de IA falsos) y PostgreSQL y Redis reales.
- **Probado con servicios reales**: visto funcionar contra el servicio de verdad.
- **Pendiente**: aún no hecho.
- **Acción tuya**: requiere tus cuentas, claves o decisiones.

> A fecha de esta entrega **ninguna integración externa se ha probado con servicios reales**: este entorno de desarrollo no tiene credenciales de Meta, Anthropic, OpenAI, Stripe ni bases de datos Neon, almacén Blob o proyecto Railway para este producto. No marques nada como «probado» hasta completar el plan de [STAGING.md §8](STAGING.md#8-plan-de-validación-con-servicios-reales).

## 1. Funcionalidades implementadas

### Atención por WhatsApp

- [x] Webhook oficial: firma verificada, idempotente y procesado en cola.
- [x] Agrupación de mensajes seguidos.
- [x] Coexistencia con la app WhatsApp Business: los ecos del móvil pasan la conversación a manual.
- [x] Embedded Signup y conexión manual.
- [x] Envío de texto, imágenes y plantillas; respeto de la ventana de 24 h.
- [x] Audios: transcripción. Imágenes del cliente: descripción.
- [x] Catálogo, búsqueda (texto y semántica), stock y variantes.
- [x] Portes por zona y franjas de entrega.
- [x] Presupuestos y pedidos con revalidación de precio y stock.
- [x] Negociación dentro de márgenes, con aprobación humana por encima.
- [x] Pago con enlace de Stripe Checkout por el importe de la BD.

### Coste de IA

- [x] Enrutado de modelos: económico (`claude-haiku-5-5`), intermedio (`claude-sonnet-5-5`, predeterminado) y avanzado (`claude-opus-5-5`, sólo para negociación, pedidos grandes, sospecha de manipulación o consultas complejas).
- [x] Reintento con el modelo avanzado antes de pasar a humano.
- [x] Respuestas directas sin IA (coste 0): saludo inicial, agradecimientos, horario, dirección y preguntas frecuentes aprobadas.
- [x] Caché:
  - de prompts (Anthropic);
  - de embeddings de consultas (30 días);
  - de búsquedas en la base de conocimiento (se invalida al cambiar los documentos).
- [x] Historial recortado por nivel (6/14/20 mensajes) y resumen de conversaciones largas con el modelo económico.
- [x] Límites de gasto diario y mensual por empresa, con aviso al 80 % y traspaso al equipo al alcanzarlos.
- [x] Tarifa prudente (alta) para modelos sin precio conocido.
- [x] Panel de consumo por nivel y por modelo.

### Seguridad comercial

- [x] **Puerta de envío** por mensaje, evaluada justo antes de enviar. Bloquea:
  - todo lo automático tras una baja;
  - lo automático durante una intervención humana (panel o móvil);
  - todo lo automático con la parada de emergencia;
  - todo envío real en modo prueba.
- [x] Parada de emergencia: por empresa (panel) y global (plataforma). Cancela lo que hubiera en cola.
- [x] Modo prueba con números autorizados. Las empresas nuevas empiezan en él.
- [x] Mensajes duplicados: idempotencia del webhook y claves únicas por respuesta. Los envíos inciertos no se repiten.
- [x] Pedidos duplicados: bloqueo del presupuesto en la transacción e índice único.
- [x] Respuestas incorrectas: la guarda contrasta los importes y datos con la BD. Si no cuadran: reintento con el modelo avanzado y, después, traspaso a humano.
- [x] Descuentos no autorizados: márgenes en el servidor, con aprobación humana por encima.
- [x] Alertas: avisos en el panel y alertas de escritorio para traspasos, límites de gasto, parada de emergencia y fallos de envío.
- [x] Recuperación tras caídas: colas persistentes en Redis, reintentos con espera, barrido de trabajos atascados y reinicio automático del worker en Railway.
- [x] Aislamiento entre empresas: consultas filtradas por empresa y RLS en todas las tablas. Probado con un usuario autenticado leyendo otra empresa.

### Experiencia del vendedor

- [x] Puesta en marcha en 8 pasos (`/setup`). El estado se calcula con datos reales.
- [x] Simulador de chat: el procesador real, sin envíos, pedidos, cobros ni movimientos de stock, y fuera de bandeja, CRM e informes.
- [x] Funciona antes de conectar WhatsApp.

### Staging

- [x] `APP_ENV=staging`:
  - impide claves reales de Stripe;
  - muestra una franja en el panel.
- [x] Script `npm run verify` que comprueba de verdad cada integración.

## 2. Probado con servicios reales

| Integración | Estado |
| --- | --- |
| WhatsApp Cloud API (recibir/enviar/medios/plantillas) | ☐ pendiente de credenciales |
| Coexistencia | ☐ pendiente (requiere número de la app Business y verificación de empresa) |
| Embedded Signup | ☐ pendiente (requiere configuración de Meta y, para terceros, Tech Provider) |
| Inicio de sesión propio y 2FA | ☑ probado en local con navegador real (alta, error de contraseña, bloqueo, 2FA con app, entrada con código); ☐ pendiente en staging |
| Neon (base de datos) | ☑ creada (Fráncfort), 6 migraciones aplicadas, 52 tablas con RLS; la web en Vercel conecta (`/api/health` → database ok) y el login responde contra ella |
| Vercel Blob (archivos) | ◐ almacén creado y conectado (`BLOB_READ_WRITE_TOKEN`); falta subir una foto real desde el panel |
| Anthropic | ☐ pendiente de clave |
| OpenAI (audio y embeddings) | ☐ pendiente de clave |
| Stripe (pago de prueba y webhook) | ☐ pendiente de clave de pruebas |
| Vercel | ◐ proyecto `mueblebot-staging` creado y compilando en Vercel (https://mueblebot-staging-adriaprojects.vercel.app); faltan Redis, Meta y Stripe |
| Railway (worker + Redis) | ☐ pendiente de proyecto |
| PostgreSQL 16 + Redis 7 locales | ☑ probados (pruebas de integración y e2e) |

## 3. Pendiente

- [ ] Ejecutar el plan de validación de [STAGING.md §8](STAGING.md#8-plan-de-validación-con-servicios-reales) y marcar la tabla anterior.
- [ ] Una o dos semanas en **modo copiloto** con la primera tienda antes del modo automático.
- [ ] Calibrar los umbrales del enrutado de modelos con conversaciones reales. Revisarlo en *Uso y límites → Respuestas por nivel*.
- [ ] Las respuestas directas sólo existen en español. En otros idiomas responde la IA.
- [ ] Fuera de alcance por decisión: facturación SaaS y facturación fiscal oficial (Verifactu/TicketBAI).
- [ ] El resto de puntos de [PENDING.md](PENDING.md).

## 4. Acciones que debes hacer tú

Sigue [STAGING.md](STAGING.md) paso a paso. Resumen:

1. ~~Neon y Blob~~: hecho (base migrada y almacén conectado).
2. **Railway**: crear el proyecto con Redis y el worker desde este repositorio, y pegar las variables.
3. **Vercel**: el proyecto `mueblebot-staging` ya está creado, con `APP_ENV`, `APP_URL`, `ENCRYPTION_KEY`, `META_WEBHOOK_VERIFY_TOKEN` y la configuración básica. Falta añadir Redis y Meta y pulsar *Redeploy*.
4. **Meta**:
   - crear la app de desarrollo;
   - añadir tu móvil como destinatario de prueba;
   - generar el token de usuario del sistema y conectarlo en el panel;
   - configurar el webhook.
   - Para coexistencia y Embedded Signup: verificación de empresa y alta como Tech Provider (puede tardar días).
5. **Stripe**: activar el modo de pruebas, copiar la `sk_test_…` y crear el endpoint del webhook.
6. **Anthropic y OpenAI**: crear las claves de staging y fijar un límite de gasto en cada consola.
7. Ejecutar `railway run npm run verify` hasta que todo salga en **OK**.
8. Hacer las 15 pruebas de [STAGING.md §8](STAGING.md#8-plan-de-validación-con-servicios-reales) con tu móvil como número de prueba.
9. **Legal**: política de privacidad, DPA con los proveedores y textos de las plantillas de marketing.

Nunca pegues claves en un chat ni en el repositorio. Introdúcelas sólo en los paneles de variables de Vercel o Railway, o en *Ajustes → Integraciones* del panel, donde se cifran.
