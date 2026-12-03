# Configuración de WhatsApp Business Cloud API

Esta guía cubre dos niveles:

1. **Plataforma** (una vez, por quien opera el SaaS): la app de Meta, el webhook y el registro insertado (Embedded Signup).
2. **Empresa cliente** (cada tienda): conectar su número desde *Ajustes → WhatsApp*.

> Sólo se usa la API oficial de Meta. No hay automatización de WhatsApp Web ni librerías no oficiales.

## 1. App de Meta (plataforma)

1. En [developers.facebook.com](https://developers.facebook.com/apps) crea una app de tipo **Empresa** vinculada a tu Business Manager.
2. Añade el producto **WhatsApp**.
3. Completa la **verificación de empresa** del Business Manager. Es necesaria para salir de los límites de prueba y para ofrecer el registro a terceros.
4. Para que otras empresas conecten sus números necesitas acceso avanzado a `whatsapp_business_management` y `whatsapp_business_messaging` (revisión de app). Lo habitual es darse de alta como **Tech Provider** (o socio de soluciones) en el programa de Meta.
5. En *Configuración de la app → Básica* copia:
   - **Identificador de la app** → `META_APP_ID` y `NEXT_PUBLIC_META_APP_ID`
   - **Clave secreta de la app** → `META_APP_SECRET` (firma de webhooks e intercambio de códigos; sólo servidor)
6. Añade tu dominio del panel en *Dominios de la app* y en la configuración del SDK de JavaScript (dominios permitidos).

### Registro insertado (Embedded Signup)

1. Añade **Inicio de sesión con Facebook para empresas**.
2. En *Configuraciones*, crea una nueva configuración de tipo **Registro insertado de WhatsApp**, con los permisos `whatsapp_business_management` y `whatsapp_business_messaging`.
3. Copia el **ID de configuración** → `NEXT_PUBLIC_META_ES_CONFIG_ID`.
4. Para **coexistencia** (seguir usando la app WhatsApp Business del móvil con el mismo número), la configuración debe admitir el alta de números de la app Business. El panel ofrece la opción explícitamente y envía `featureType: whatsapp_business_app_onboarding`.

Sin estas variables, el panel muestra el aviso correspondiente y ofrece sólo la conexión manual.

## 2. Webhook (plataforma)

Un único webhook para toda la plataforma. Los eventos se enrutan a cada empresa por `phone_number_id` / `waba_id`.

1. En *WhatsApp → Configuración* (o *Webhooks*):
   - **URL de devolución de llamada**: `https://TU_DOMINIO/api/webhooks/whatsapp`
   - **Token de verificación**: el valor de `META_WEBHOOK_VERIFY_TOKEN` (cadena aleatoria larga)
2. Suscribe los campos:
   - `messages` (mensajes y estados)
   - `message_template_status_update`
   - `account_update`
   - Para coexistencia: `smb_message_echoes`, `history`, `smb_app_state_sync`
3. Cada cuenta de WhatsApp Business se suscribe a la app (`POST /{waba_id}/subscribed_apps`). El panel lo hace al conectar.

La ruta rechaza con 401 cualquier POST sin firma `X-Hub-Signature-256` válida y responde 403 a verificaciones con un token incorrecto.

## 3. Conectar el número de una empresa (panel)

*Ajustes → WhatsApp* ofrece dos vías:

### a) Registro insertado (recomendado)

El responsable de la tienda pulsa **Conectar con Meta**, inicia sesión con su cuenta de Facebook, elige o crea su Business Manager y su cuenta de WhatsApp Business, y verifica el número. Al terminar, el servidor:

1. intercambia el código por un token de negocio (`/oauth/access_token`, con `META_APP_SECRET`);
2. lee los datos del número, suscribe la app a la WABA y registra el número con un PIN de verificación en dos pasos (salvo coexistencia);
3. en coexistencia, solicita la sincronización de contactos e historial (`smb_app_data`);
4. sincroniza las plantillas;
5. guarda el token **cifrado** (AES-256-GCM). Nunca se devuelve al navegador.

### b) Conexión manual

Para entornos donde ya existe un usuario del sistema en el Business Manager:

1. *Business Manager → Usuarios del sistema*: crea un usuario de sistema administrador, asígnale la app y la WABA con control total y genera un token **sin caducidad** con `whatsapp_business_management` y `whatsapp_business_messaging`.
2. En el panel introduce el ID de la WABA, el ID del número y el token. Si el número no está registrado aún en Cloud API, añade un PIN de 6 dígitos.

El panel verifica el token contra Graph API antes de guardarlo.

## 4. Coexistencia con la app WhatsApp Business

- Los mensajes que el vendedor envía desde el móvil llegan como ecos (`smb_message_echoes`) y aparecen en la bandeja. Esa conversación **pasa a modo manual** (con aviso al equipo) para que la IA y el vendedor no se pisen. Se devuelve a la IA desde la bandeja.
- El historial reciente (hasta 6 meses, según Meta) se importa al conectar si el usuario lo autoriza en el móvil.
- Limitaciones de Meta en coexistencia (revisar la documentación vigente): rendimiento de envío reducido, algunas funciones de la app no disponibles y la app del móvil debe abrirse periódicamente para mantener el vínculo.

## 5. Plantillas y ventana de 24 h

- Fuera de las 24 h desde el último mensaje del cliente sólo se pueden enviar **plantillas aprobadas**. El panel lo aplica: el redactor pasa a modo plantilla y las automatizaciones exigen plantillas `APPROVED`.
- Las plantillas se crean en *WhatsApp Manager* y se sincronizan cada 6 h o con **Sincronizar plantillas**. Las eliminadas en Meta se eliminan también aquí.
- Las automatizaciones con plantillas de categoría **MARKETING** exigen consentimiento comercial del cliente. Las bajas («baja», «stop»…) se registran automáticamente y bloquean cualquier plantilla MARKETING posterior, también las enviadas a mano desde la bandeja.
- Plantillas recomendadas para la tienda: confirmación de pedido (UTILITY), aviso de entrega (UTILITY), recordatorio de presupuesto (MARKETING o UTILITY según el texto), aviso de vuelta de stock (UTILITY), seguimiento posventa (MARKETING).

## 6. Calidad y límites de Meta

- **Límites de mensajería**: Meta limita los clientes únicos iniciados por la empresa cada 24 h según el nivel de la cuenta. Sube con volumen y calidad.
- **Calificación de calidad**: bloqueos y denuncias la bajan. Evita enviar plantillas comerciales sin consentimiento: las automatizaciones ya lo impiden y los envíos manuales quedan bajo responsabilidad del agente.
- **Rendimiento**: `WA_SEND_RATE_PER_SECOND` limita los envíos por número en el worker. El valor por defecto es conservador.
- **Errores**: 429/5xx se reintentan con backoff. Los errores definitivos (número no válido, plantilla pausada, fuera de ventana) no se reintentan y generan aviso.

## 7. Comprobación

1. Envía un WhatsApp al número conectado.
2. En la bandeja debe aparecer en segundos. Con la IA en modo automático y una clave de IA válida, responderá tras el antirrebote.
3. En *Ajustes → WhatsApp* el estado debe ser **Conectado**, con la calidad y el límite que informa Meta.
