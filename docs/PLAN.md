# Plan técnico y análisis de costes

## Decisiones principales

| Decisión | Motivo |
| --- | --- |
| **Sólo la Cloud API oficial de Meta** | Cumple las políticas de WhatsApp, evita bloqueos y permite coexistencia con la app Business del móvil. |
| **Webhook → Postgres → cola** | La ruta responde en milisegundos y nunca pierde eventos: si Redis falla, el barrido los recupera desde la base de datos. |
| **Worker persistente aparte (BullMQ)** | Antirrebote, reintentos, rate limit por número y trabajos programados no encajan en funciones sin servidor. |
| **Reglas de negocio deterministas fuera del modelo** | Precios, descuentos, portes, stock y plazos se calculan en código (`src/domain`). La IA conversa y elige herramientas, pero no decide importes. |
| **Guarda de datos posterior** | Aunque el modelo se equivoque, ningún importe o fecha que no venga de una herramienta llega al cliente. |
| **Proveedor de IA intercambiable** | Interfaz neutral con Anthropic y OpenAI. Cada empresa elige proveedor, modelo y clave. |
| **Multiempresa desde el primer día** | `org_id` + RLS en todas las tablas, roles por empresa y superadministración. Preparado para vender como SaaS. |
| **Neon + Vercel Blob + inicio de sesión propio** | Postgres gestionado con RLS (Neon, Fráncfort) conectado desde Vercel; archivos privados con URL firmadas (Blob); cuentas, sesiones y 2FA dentro de la app, sin depender de otro servicio. |

## Flujo comercial (14 fases) → implementación

| Fase | Dónde se resuelve |
| --- | --- |
| 1. Recibir al cliente | Prompt (saludo en el tono configurado, se identifica como asistente virtual) y contexto del anuncio de Clic a WhatsApp si lo hay |
| 2. Identificar el producto | Prompt + `search_products` (texto completo en español, trigramas y filtros estructurados) |
| 3. Preferencias | Prompt + `update_customer_profile` (presupuesto, medidas, estilo, intereses al CRM) |
| 4. Consultar el catálogo | `search_products`, `get_product_details` (sólo datos públicos; nunca márgenes) |
| 5. Presentar productos | Respuesta + `send_product_media` (fotos y vídeos reales del catálogo) |
| 6. Resolver dudas | `get_product_details`, `search_knowledge` (RAG sobre la base de conocimiento) |
| 7. Calcular el transporte | `calculate_shipping`: zonas por CP, pie de calle o subida, planta y ascensor, montaje, portes gratis por importe |
| 8. Alternativas y complementos | `find_alternatives` (similares, más económicos, complementos), `create_stock_alert` |
| 9. Datos del pedido | Prompt + validación en `create_order` (dirección, CP con cobertura, planta y ascensor) |
| 10. Presupuesto | `create_quote` con precios recalculados en servidor y caducidad |
| 11. Confirmar condiciones | Prompt + resumen del presupuesto, con oferta negociada vigente comprobada por el backend |
| 12. Pago o confirmación | `create_order` → enlace de Stripe Checkout o pedido pendiente de confirmación del vendedor, según la configuración |
| 13. Registrar el pedido | `orders`, `order_items`, `order_events`; número correlativo por empresa; reserva de franja atómica |
| 14. Informar del estado | `get_order_status` a demanda y avisos automáticos al cambiar el estado en el panel (si la ventana de 24 h lo permite; si no, con plantilla vía automatizaciones) |

La negociación usa `negotiate_price` (motor determinista). Lo que excede el margen genera una solicitud de descuento y el traspaso a un vendedor.

## Lo que no incluye esta versión

- **Cobro de la suscripción SaaS a las empresas**: hay tablas `plans` y `subscriptions` y límites por empresa, pero no la facturación recurrente (no era prioritaria).
- **Otros canales** (Instagram, Messenger, web chat): la arquitectura lo permite, pero sólo se implementa WhatsApp.
- **Facturación electrónica oficial** (TicketBAI, Verifactu): la factura del panel es un documento imprimible con numeración correlativa. Si la tienda está obligada a esos sistemas, debe emitir la factura legal desde su software homologado.

## Análisis de costes

> Cifras **orientativas** para planificar. El panel mide el coste real por empresa y conversación a partir de `usage_events`. Verifica siempre las tarifas vigentes de cada proveedor.

### IA por conversación

Supuestos de una conversación de venta típica:

- 8 respuestas de la IA.
- Unas 1,5 llamadas al modelo por respuesta (por las herramientas).
- Unos 7.000 tokens de instrucciones y herramientas cacheados.
- Unos 3.500 tokens variables por llamada (historial, contexto y resultados).
- Unos 350 tokens de salida por respuesta.

| Modelo (tarifa USD/M tokens entrada · salida) | Coste por respuesta | **Por conversación** | 3.000 conversaciones/mes |
| --- | --- | --- | --- |
| `claude-opus-5-5` (4 · 20) | ≈ 0,030 $ | **≈ 0,24 $** | ≈ 720 $ |
| `claude-sonnet-5-5` (2 · 10) | ≈ 0,015 $ | **≈ 0,12 $** | ≈ 360 $ |
| `claude-haiku-5-5` (0,10 · 0,50) | ≈ 0,0008 $ | **≈ 0,006 $** | ≈ 20 $ |

### Enrutado de modelos (configuración por defecto)

El modelo más caro ya **no** es el predeterminado. Cada mensaje se clasifica con reglas deterministas, sin gastar tokens (`src/ai/routing.ts`):

| Nivel | Modelo por defecto | Cuándo |
| --- | --- | --- |
| Directo (sin IA) | — | Saludo inicial, agradecimientos, horario, dirección y preguntas frecuentes aprobadas (`src/domain/direct-answers.ts`) |
| Económico | `claude-haiku-5-5` | Saludos con contexto, preguntas frecuentes, estado de pedido, resúmenes y descripción de imágenes |
| Intermedio | `claude-sonnet-5-5` | Recomendaciones, dudas de producto, transporte: la conversación normal |
| Avanzado | `claude-opus-5-5` | Negociación, carritos de 3 o más productos, sospecha de manipulación, mensajes largos o con muchas preguntas, y reintento cuando la guarda bloquea una respuesta del intermedio |

Con OpenAI los niveles son `gpt-5-nano`, `gpt-5-mini` y `gpt-5-mini`. Cada nivel se puede cambiar en *Asistente IA → Modelo y rendimiento*, y el enrutado se puede desactivar para usar siempre un único modelo.

El historial también se recorta por nivel: 6, 14 y 20 mensajes, o 10 si hay un resumen.

Estimación con la mezcla típica de 8 respuestas: 2 directas, 1 económica, 4 intermedias y 1 avanzada.

| Coste | Por conversación | 3.000 conversaciones/mes |
| --- | --- | --- |
| Todo en `claude-opus-5-5` (antes) | ≈ 0,24 $ | ≈ 720 $ |
| Todo en `claude-sonnet-5-5` | ≈ 0,12 $ | ≈ 360 $ |
| **Enrutado** | **≈ 0,09 $** | **≈ 275 $** (un 60 % menos que antes) |

La cifra real aparece en *Ajustes → Uso y límites → Respuestas por nivel*. Calíbrala con conversaciones reales antes de extrapolar.

**Límites**: cada empresa tiene un límite diario (10 $ por defecto) y otro mensual, en *Ajustes → Seguridad comercial*. Al 80 % se avisa. Al 100 % las conversaciones pasan al equipo: ningún cliente se queda sin respuesta en silencio. Como segunda barrera, fija también un límite en la consola de cada proveedor.

Otros costes de IA:

- Transcripción de audio: unos 0,003 $ por minuto (`gpt-4o-mini-transcribe`).
- Imágenes: se cobran como tokens de entrada del modelo (del orden de 1.000 a 1.600 tokens por foto).
- Embeddings de la base de conocimiento: céntimos por miles de documentos.

### WhatsApp (Meta)

- **Mensajes de servicio** (respuestas dentro de las 24 h desde el último mensaje del cliente): **gratuitos**. Es la mayor parte del tráfico de un asistente de ventas.
- **Plantillas de utilidad** dentro de una ventana abierta: gratuitas. Fuera de ella se cobran por mensaje entregado.
- **Plantillas de marketing**: se cobran por mensaje entregado según el país del destinatario. Consulta la tarifa vigente para España en la documentación de precios de Meta y configúrala en `/admin` para que el panel estime el gasto.
- Si el cliente llega desde un anuncio de **Clic a WhatsApp**, Meta abre una ventana gratuita ampliada (72 h).

### Infraestructura (una tienda, orientativo)

| Servicio | Plan | Coste aproximado/mes |
| --- | --- | --- |
| Vercel | Pro | 20 $ por miembro |
| Neon | Gratis en staging; Launch en producción (según uso) | 0–20 $ |
| Vercel Blob | Incluido en Pro hasta su cuota; después por GB | 0–5 $ |
| Railway | Worker + Redis | 10–30 $ según uso |
| **Total** | | **≈ 30–75 $** + IA + plantillas |

La infraestructura se comparte entre todas las empresas en modo SaaS, así que el coste por tienda baja con cada cliente nuevo. El coste variable dominante es la IA.
