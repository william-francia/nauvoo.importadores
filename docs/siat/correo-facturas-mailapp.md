# Entrega automática de facturas por Gmail / MailApp

El checkout ofrece **Correo electrónico** cuando el cliente tiene un correo registrado. El vendedor confirma destino y consentimiento. El worker entrega exclusivamente el PDF de esa factura cuando consta `908`, `transaccion=true`, recepción persistida, XML firmado y estado `VALIDADA`. La venta y el estado fiscal no dependen del proveedor de correo. WhatsApp automático está apagado por defecto; su código y la entrega manual autorizada permanecen disponibles.

No hay dominio propio ni `RESEND_API_KEY`/`SIAT_EMAIL_FROM` configurados en el proyecto. Si se configura un dominio verificado y esos dos secretos, el worker conserva Resend como alternativa. Sin ellos usa MailApp. [Google indica 100 destinatarios diarios para cuentas personales; el límite puede cambiar](https://developers.google.com/apps-script/guides/services/quotas). MailApp verifica la cuota antes de enviar y no compra capacidad adicional.

## Conexión de la cuenta Gmail (acción privada del propietario)

1. En [script.google.com](https://script.google.com), crear un proyecto independiente y copiar el contenido de `scripts/siat-facturas-mailapp.gs`. Revisar que la cuenta sea el remitente deseado. El script usa sólo MailApp; no lee la bandeja.
2. Generar una clave aleatoria de al menos 32 caracteres fuera del repositorio. Guardar **el mismo valor** en Propiedades del script (`SIAT_MAILAPP_HMAC_KEY`) y en Supabase Edge Functions Secrets (`SIAT_MAILAPP_HMAC_KEY`). No ponerlo en el frontend, Git ni mensajes. No sustituir `SIAT_NOTIFICACION_HMAC_KEY`, que protege otro flujo.
3. Autorizar MailApp en esa cuenta y desplegar como aplicación web: **Ejecutar como yo**; **Acceso: cualquiera**. El endpoint público rechaza solicitudes sin HMAC válido, vencidas o repetidas. Copiar la URL terminada en `/exec` al secreto de Supabase `SIAT_MAILAPP_URL`. La URL por sí sola no autoriza envíos.
4. Confirmar que `RESEND_API_KEY` y `SIAT_EMAIL_FROM` sigan ausentes si se desea usar MailApp. No activar `SIAT_WHATSAPP_AUTO_HABILITADO`; su ausencia mantiene WhatsApp automático apagado.
5. Para un envío real autorizado, usar una factura **ya VALIDADA** cuyo checkout tenga `canal=CORREO`, destinatario y consentimiento, y entrega pendiente. No reenviar una factura que figure `ENVIADA`; la factura 7 ya tiene entrega WhatsApp confirmada. Si no existe factura elegible, esperar a la siguiente venta autorizada por el propietario y seleccionar Correo electrónico.

## Seguridad y resultados

El worker firma `timestamp + nonce + cuerpo` con HMAC-SHA256. Apps Script comprueba ventana de 5 minutos, firma, formato del PDF, cuota y unicidad bajo LockService. Registra la entrega antes de llamar a MailApp. Una respuesta incierta queda `INCIERTA` en NUVOO y requiere revisión; no se reenvía a ciegas. El registro `ENVIADA` significa que MailApp aceptó la solicitud, no que el cliente abrió el correo. No se registran el PDF, destinatario ni secretos en logs del script.

El cuerpo JSON firmado usa escapes ASCII para los caracteres acentuados; Apps Script reconstruye el texto original al interpretarlo. Una prueba protegida `mailapp-probe` en `siat-maintenance` envía un cuerpo sin destinatario ni PDF: `PAYLOAD` (HTTP 200) confirma URL y HMAC sin llamar a MailApp. El worker conserva únicamente el código de rechazo del proveedor en `entrega_error_codigo` y en auditoría, sin guardar el cuerpo ni el destinatario en los logs. Un rechazo explícito previo al envío queda `CONFIGURACION_PENDIENTE`; un timeout o respuesta ambigua permanece `INCIERTA` y no se reenvía automáticamente.

El secreto de Supabase y las Propiedades del script deben configurarse antes de esperar entregas automáticas. Sin configuración, el checkout deja `CONFIGURACION_PENDIENTE` y conserva la venta y factura. El despliegue de `siat-worker` publica la entrega automática; `siat-gateway` permite el envío administrativo confirmado de una factura existente con MailApp y la consulta de disponibilidad. No requiere migración. El proyecto Supabase sigue en PRUEBAS.
