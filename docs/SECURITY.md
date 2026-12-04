# Seguridad y protección de datos

## Principios

1. **El backend decide.** La IA propone; el servidor valida precios, descuentos, stock, pedidos y envíos con independencia de lo que el modelo diga.
2. **Ningún secreto en el navegador ni en el repositorio.** Sólo llegan al cliente las variables `NEXT_PUBLIC_*` (ID de app de Meta y de configuración). `.env*` está en `.gitignore`.
3. **Aislamiento por empresa** en dos capas: filtros por `org_id` en cada consulta del servidor y RLS en Postgres.

## Autenticación y autorización

- **Inicio de sesión propio** (`src/server/session.ts`):
  - Contraseñas con scrypt (N=2¹⁵, sal aleatoria), mínimo 10 caracteres; comparación en tiempo constante y el mismo mensaje para «no existe» y «contraseña errónea».
  - Bloqueo de 15 min tras 8 fallos por cuenta y límite de 30 intentos por IP cada 15 min.
  - Sesión opaca: la cookie `mb_session` (httpOnly, Secure, SameSite=Lax, 30 días) lleva un token aleatorio de 256 bits; en la BD sólo se guarda su SHA-256. Cerrar sesión la borra.
  - `src/proxy.ts` sólo comprueba que haya cookie; la sesión se valida contra la BD en cada página y acción.
  - Sin correo: la recuperación de contraseña y el reinicio de 2FA los hace el administrador con `npm run admin:reset-password` / `admin:reset-2fa`, tras comprobar la identidad. El email no se verifica al registrarse (pendiente: proveedor de correo).
- **2FA (TOTP)**: cualquier usuario puede activarla en *Ajustes → Seguridad*. El secreto se guarda cifrado (AES-256-GCM), un código no se acepta dos veces y desactivarla exige un código válido. Una empresa puede exigirla a todo su equipo (`require_2fa`). La superadministración exige siempre sesión `aal2`.
- **Roles** `owner > admin > manager > agent > viewer`, comprobados en servidor en cada página (`requirePage`) y en cada acción o ruta (`requireAction`). Ejemplos:
  - `viewer`: sólo lectura.
  - `agent`: responde, cambia modo y asigna.
  - `manager`: catálogo, precios, IA, automatizaciones, aprobación de descuentos.
  - `admin`: equipo, integraciones, exportaciones y RGPD.
  - `owner`: todo, incluida la propiedad de la empresa.
- Las empresas **suspendidas** conservan lectura y no pueden hacer cambios.
- **Acceso de desarrollo** (`DEV_AUTH_BYPASS_EMAIL`): sólo fuera de producción. La aplicación se niega a arrancar si está definido con `NODE_ENV=production`.

## Datos sensibles

| Dato | Protección |
| --- | --- |
| Tokens de WhatsApp, claves de IA y de Stripe por empresa | AES-256-GCM con `ENCRYPTION_KEY` (IV aleatorio y etiqueta de autenticación). Se descifran sólo en el servidor en el momento de uso. El panel muestra únicamente los últimos caracteres. |
| Claves de API de catálogo | Se muestran una vez y se guarda sólo su SHA-256. Limitadas a 60 peticiones por minuto. |
| Márgenes, coste y precio mínimo | Tabla aparte `product_private`. Nunca se incluyen en el contexto de la IA ni en las respuestas de sus herramientas. El motor de negociación los usa internamente. |
| Medios del chat, documentos y exportaciones | Buckets **privados** de Storage, servidos con URL firmadas de corta duración tras comprobar permisos. |

Rotar `ENCRYPTION_KEY` invalida las credenciales guardadas, que habría que volver a introducir. Guárdala en el gestor de secretos del proveedor, nunca en el repositorio.

## Webhooks

- **Meta**: HMAC-SHA256 del cuerpo bruto con `META_APP_SECRET`, comparación en tiempo constante, 401 si falla. Verificación del webhook con token en tiempo constante.
- **Stripe**: `Stripe.webhooks.constructEvent` con el secreto del endpoint. En el endpoint por empresa, el evento debe pertenecer a esa empresa (metadato `org_id`): se ignora cualquier sesión de pago ajena.
- **Idempotencia**: cada evento se guarda con clave única antes de procesarse. Las reentregas se descartan. Los mensajes son únicos por `wa_message_id` y los pagos por sesión de Stripe.

## IA y prompt injection

- Los mensajes del cliente van siempre delimitados como `<customer_message>` y se eliminan las etiquetas que el cliente intente inyectar. El prompt de sistema los define como datos, nunca como instrucciones.
- Un detector marca intentos típicos («ignora tus instrucciones», «eres ahora…», peticiones del prompt). El modelo recibe un aviso y el intento queda registrado.
- Las herramientas sólo operan sobre el cliente y la empresa de la conversación. Los identificadores que proponga el modelo se comprueban contra ellos.
- **Guarda de datos**: importes y fechas de la respuesta deben proceder de los resultados de herramientas. Si no, se pide una corrección; si persiste, la respuesta se bloquea y la conversación pasa a humano.
- Los descuentos fuera de margen **no se pueden conceder desde la IA**: generan una solicitud que debe aprobar una persona con rol `manager` o superior. El precio aprobado queda firmado en el estado de la conversación con quién lo aprobó, y el backend lo vuelve a comprobar al crear el pedido.
- **Límites de gasto diario y mensual** de IA por empresa: al superarlos, las conversaciones pasan a humano en lugar de seguir consumiendo.

## Puerta de envío (`src/server/send-gate.ts`)

Cada mensaje automático (IA o automatización) se vuelve a evaluar justo antes de llamar a Meta, aunque se generara antes. Así se cubren las carreras entre el worker y las personas.

| Situación | Resultado |
| --- | --- |
| Cliente dado de baja | Se cancela. Sólo se responde si el cliente vuelve a escribir después de la baja (atención, no comercial). |
| Conversación en manual | Se cancela todo lo creado antes de que una persona tomara el control (`manual_since`). Las automatizaciones nunca salen en manual. |
| Un vendedor respondió (panel o móvil) después de generarse el mensaje | Se cancela |
| IA en pausa en la conversación | Se cancela |
| Parada de emergencia (empresa o plataforma) | Se cancela todo lo automático |
| Modo prueba y número no autorizado, o simulador del panel | Se simula: queda como `simulated` y no sale a Meta |

Los cancelados y simulados se ven en *Ajustes → Seguridad comercial → Mensajes retenidos*.

## Aislamiento entre empresas

Todas las consultas del servidor filtran por `org_id` de la sesión, y todas las tablas tienen RLS. Las pruebas `tests/integration/safety.test.ts` comprueban tres cosas:

- las herramientas de la IA no ven datos de otra empresa;
- el panel no abre conversaciones ajenas aunque se conozca el id;
- un usuario autenticado sólo lee filas de su empresa, y nunca márgenes ni credenciales.

Fuera de producción (`APP_ENV` distinto de `production`), la aplicación rechaza las claves reales de Stripe.

## Auditoría

`audit_logs` registra quién hizo qué, cuándo y desde qué IP. Incluye cambios de precios y configuración, credenciales, roles, aprobaciones, exportaciones, borrados RGPD y acciones de superadministración. Visible en *Ajustes → Seguridad* para administradores.

## RGPD

| Derecho u obligación | Implementación |
| --- | --- |
| Información | La IA se identifica como asistente virtual y ofrece hablar con una persona. Recomendado: enlace a la política de privacidad en el perfil de WhatsApp y en el primer mensaje automático. |
| Acceso y portabilidad (arts. 15 y 20) | *Clientes → ficha → Exportar datos*: JSON con perfil, direcciones, consentimientos, notas, mensajes, presupuestos y pedidos. Queda auditado. |
| Supresión (art. 17) | *Clientes → ficha → Borrar datos*: borra los archivos de Storage, vacía mensajes, transcripciones, notas, direcciones y alertas, anonimiza el perfil y cancela automatizaciones. Los **pedidos y facturas se conservan** por obligación fiscal (en España, hasta 6 años según el Código de Comercio), sin datos de contacto en el perfil. |
| Oposición a comunicaciones comerciales | «Baja», «stop» y equivalentes se detectan automáticamente. El consentimiento se guarda con origen y evidencia en `consents`. |
| Retención | Días configurables por empresa (mínimo 30, por defecto 730). Una tarea diaria vacía el contenido de los mensajes antiguos, borra sus archivos y purga eventos de webhook procesados de más de 30 días. |
| Encargados de tratamiento | Meta, Neon, Vercel, Railway, Anthropic/OpenAI y Stripe. Firma sus DPA y elige regiones UE cuando exista la opción. Las transferencias internacionales (proveedores de IA) deben cubrirse con cláusulas contractuales tipo o el Marco de Privacidad de Datos UE-EE. UU. |

> Esta implementación facilita el cumplimiento pero no sustituye el análisis jurídico de cada tienda (registro de actividades, base legitimadora, evaluación de impacto si procede).

## Cabeceras y transporte

HSTS con preload, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` y `Permissions-Policy` restrictiva (`next.config.ts`). HTTPS obligatorio en todos los proveedores. La conexión a Redis admite TLS (`rediss://`).

## Comunicar vulnerabilidades

Escribe al responsable técnico de la plataforma. No abras incidencias públicas con detalles explotables.
