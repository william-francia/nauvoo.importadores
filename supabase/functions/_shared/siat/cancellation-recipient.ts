import { maskRecipient, normalizeRecipient, recipientHmac, type NotificationChannel } from "./notification-evidence.ts";
import type { SiatRepository } from "./repository.ts";

// La preparación es previa a la RPC fiscal y no declara un envío.
export async function prepareCancellationRecipient(repository: SiatRepository, invoiceId: string, actor: string, hmacKey: string, operation: "ANULACION" | "REVERSION" = "ANULACION") {
  const db = repository.db;
  const invoice = await repository.invoice(invoiceId);
  if (invoice.ambiente !== "PRUEBAS" || !(operation === "ANULACION" ? ["VALIDADA", "ANULACION_PENDIENTE", "ANULADA"].includes(invoice.estado_fiscal) : ["ANULADA", "REVERSION_PENDIENTE", "REVERTIDA"].includes(invoice.estado_fiscal))
    || invoice.codigo_estado !== 908 || invoice.transaccion !== true || !invoice.codigo_recepcion) {
    throw new Error("ANULACION_FACTURA_NO_VALIDADA");
  }
  const existing = await db.from("siat_9a_notificaciones").select("estado,envio_intentado_at").eq("factura_id", invoiceId).eq("operacion", operation).maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data) {
    if (existing.data.estado !== "PENDIENTE" || existing.data.envio_intentado_at) throw new Error("ANULACION_NOTIFICACION_REQUIERE_REVISION");
    return;
  }
  if (invoice.estado_fiscal !== (operation === "ANULACION" ? "VALIDADA" : "ANULADA")) throw new Error("OPERACION_FACTURA_NO_ELEGIBLE");
  if (invoice.origen_fiscal !== "VENTA" || !await repository.checkoutInvoiceAllowed(invoiceId)) throw new Error("ANULACION_DESTINATARIO_NO_PREPARADO");
  const checkout = await db.from("siat_checkout_ventas").select("canal,destinatario,consentimiento,venta_id").eq("factura_id", invoiceId).maybeSingle();
  if (checkout.error) throw checkout.error;
  const source = checkout.data;
  if (!source || source.venta_id !== invoice.venta_id || source.consentimiento !== true || !["WHATSAPP", "CORREO"].includes(source.canal)) {
    throw new Error("ANULACION_DESTINATARIO_O_CONSENTIMIENTO_FALTANTE");
  }
  const channel = source.canal as NotificationChannel;
  const recipient = normalizeRecipient(channel, source.destinatario);
  const hmac = await recipientHmac(hmacKey, channel, recipient);
  const prepared = await db.rpc("siat_9a_guardar_notificacion", {
    p_factura: invoiceId, p_actor: actor, p_operacion: operation, p_canal: channel,
    p_destino_hmac: hmac, p_destino_mascara: maskRecipient(recipient), p_accion: "PREPARAR", p_confirmacion: true,
  });
  if (prepared.error || prepared.data !== "PENDIENTE") throw prepared.error ?? new Error("ANULACION_DESTINATARIO_NO_PREPARADO");
}
