# Operación

> **Configuración actual (diciembre 2026): solo Vercel + Neon, chatbot sencillo.** Sin `REDIS_URL` no hay worker ni Railway: cada mensaje se procesa en la función del webhook (`after()`), con cerrojos y límites en Postgres y un barrido de recuperación que se lanza con los avisos de Meta y con Vercel Cron (`/api/cron`). Con `SALES_FEATURES=false` están desactivados ventas, pagos (Stripe), entregas y automatizaciones. Lo que este documento dice de Redis, Railway o Stripe aplica solo si se activan. Guía vigente: [STAGING.md](STAGING.md).


## Copias de seguridad

| Qué | Cómo | Responsable |
| --- | --- | --- |
| Base de datos | Neon guarda el historial y permite restaurar a cualquier instante dentro de la ventana del plan (6 h en el gratuito; más en los de pago). | Neon |
| Copia lógica adicional (recomendada) | `pg_dump` diario a un almacenamiento externo cifrado (otra cuenta o proveedor), con retención de 30 días. | Plataforma |
| Archivos (fotos, audios, documentos) | No los cubren las copias de la base de datos. Cópialos periódicamente desde Vercel Blob (`list` + `get` del SDK `@vercel/blob`) a un almacenamiento externo. | Plataforma |
| Redis | No requiere copia: el estado de verdad está en Postgres y el barrido reconstruye las colas. | — |
| Secretos | `ENCRYPTION_KEY` y las variables de entorno guardadas en el gestor de secretos del equipo. **Sin `ENCRYPTION_KEY` no se pueden descifrar las credenciales guardadas.** | Plataforma |

Ejemplo de copia lógica (desde un runner con acceso a la conexión directa):

```bash
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges --schema=public --schema=auth --file="mueblebot-$(date +%F).dump"
```

## Restauración

### A. Error humano reciente (borrado o actualización masiva)

1. En Neon: *Branches → Create branch* desde un instante anterior al error (o *Restore*) y conéctate a esa rama nueva.
2. Extrae sólo las filas afectadas (`pg_dump --table=… --data-only` o consultas) y reinsértalas en producción.
3. Registra la intervención en el registro de auditoría con una nota.

### B. Pérdida total del proyecto

1. Crea una base Neon nueva (Vercel → Storage) y ejecuta `npm run db:migrate`.
2. Restaura la última copia:
   ```bash
   pg_restore --dbname="$NEW_DATABASE_URL" --data-only --disable-triggers --no-owner mueblebot-AAAA-MM-DD.dump
   ```
3. Restaura los archivos en Vercel Blob desde la copia externa.
4. Actualiza `DATABASE_URL` (y `BLOB_READ_WRITE_TOKEN` si cambia el almacén) en Vercel y Railway. Mantén **la misma** `ENCRYPTION_KEY`.
5. Los usuarios de `auth.users` viven en el esquema `auth`: inclúyelo en la copia (`--schema=auth`) o pide a los usuarios que restablezcan la contraseña.
6. Comprueba `/api/health` y envía un mensaje de prueba.

### C. Redis perdido o vaciado

No hay pérdida de mensajes. Al arrancar, el worker vuelve a registrar las tareas programadas y el **barrido** (cada minuto) reencola:

- eventos de webhook persistidos y no procesados;
- conversaciones con mensajes entrantes sin procesar;
- medios pendientes.

Los envíos que estaban «enviándose» pasan a fallidos con aviso para revisión manual, para no duplicar mensajes al cliente.

Prueba la restauración al menos una vez por trimestre en un proyecto aparte.

## Monitorización

- **Salud**: `GET /api/health` (Postgres y Redis). Configura un monitor externo cada minuto con alerta si devuelve distinto de 200.
- **Colas**: `/admin` muestra trabajos en espera, activos, retrasados y fallidos por cola, más el estado de cada empresa.
- **Logs**: JSON estructurado (pino) con `service` = `mueblebot` o `mueblebot-worker`. Envíalos a Better Stack, Datadog, Axiom o similar desde Vercel (Log Drains) y Railway.
- **Avisos dentro del producto**: traspasos urgentes, fallos de envío, número desconectado, plantillas rechazadas, pagos y límite de gasto de IA. Se ven en *Avisos* y como notificaciones de escritorio.
- **Costes**: el panel de inicio muestra el gasto de IA, transcripción y WhatsApp por empresa a partir de `usage_events`.

## Incidencias frecuentes

| Síntoma | Causa probable | Qué hacer |
| --- | --- | --- |
| Llegan mensajes pero no se responden | Worker caído, sin clave de IA o límite de gasto alcanzado | Logs de Railway; *Ajustes → Integraciones*; *Ajustes → Uso y límites*. Las conversaciones afectadas pasan a humano con el motivo. |
| No llegan mensajes | Webhook mal configurado, firma no válida (`META_APP_SECRET` distinto) o WABA sin suscribir | Logs con «Firma de webhook de Meta no válida»; *Ajustes → WhatsApp → Comprobar estado*; revisar la suscripción en Meta. |
| Error 131047 al responder | Ventana de 24 h cerrada | Usa una plantilla. El redactor lo indica. |
| Error 131026 / mensaje no entregable | El número no tiene WhatsApp o bloqueó a la empresa | Nada que reintentar. Queda marcado como fallido. |
| Token de WhatsApp inválido (190) | Token caducado o revocado | Reconectar en *Ajustes → WhatsApp*. Usa tokens de usuario del sistema sin caducidad. |
| Plantilla rechazada o pausada | Calidad o contenido | Revisar en WhatsApp Manager. Las automatizaciones que la usan dejan de enviar. |
| Mensajes «Estado incierto tras reinicio» | El worker se reinició durante un envío | Revisar la conversación y reenviar a mano si procede. |

## Mantenimiento

- **Migraciones**: añade un archivo nuevo en `db/migrations` (nunca modifiques uno aplicado) y ejecuta `npm run db:migrate` antes de desplegar el código que lo use.
- **Versión de Graph API**: `META_GRAPH_VERSION`. Meta retira versiones unos dos años después de publicarlas: revisa el registro de cambios y actualiza con pruebas.
- **Tarifas**: los precios por token están en `src/server/usage.ts` y las tarifas de WhatsApp por empresa en `/admin`. Revísalos cuando cambien las tarifas de los proveedores.
- **Dependencias**: `npm audit` y actualizaciones mensuales con la batería de pruebas completa.
