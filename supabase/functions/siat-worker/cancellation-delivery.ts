import { SiatRepository } from "../_shared/siat/repository.ts";
import { buildEmailNotice, sendResendEmail } from "../_shared/siat/notification-email.ts";
import { normalizeRecipient, recipientHmac } from "../_shared/siat/notification-evidence.ts";
import { sha256Hex } from "../_shared/siat/encoding.ts";
import { sendWhatsAppCancellationNotice, whatsappConfigured } from "../_shared/siat/whatsapp-document.ts";

export async function deliverCancellation(repository: SiatRepository, invoiceId: string, actor: string): Promise<"PENDIENTE" | "ENVIADA" | "INCIERTA"> {
  const db = repository.db;
  const invoice = await repository.invoice(invoiceId);
  if (invoice.ambiente !== "PRUEBAS" || invoice.origen_fiscal !== "VENTA" || invoice.estado_fiscal !== "ANULADA"
    || !await repository.checkoutInvoiceAllowed(invoiceId)) return "PENDIENTE";
  if (!actor) {
    const original = await db.from("siat_outbox").select("payload").eq("factura_id", invoiceId).eq("tipo_tarea", "ANULAR_FACTURA")
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (original.error) throw original.error;
    actor = typeof original.data?.payload?.actor === "string" ? original.data.payload.actor : "";
  }
  if (!actor) return "PENDIENTE";
  const checkout = await db.from("siat_checkout_ventas").select("canal,destinatario,consentimiento,venta_id").eq("factura_id", invoiceId).maybeSingle();
  if (checkout.error) throw checkout.error;
  const delivery = checkout.data;
  if (!delivery || delivery.venta_id !== invoice.venta_id || delivery.consentimiento !== true || !["WHATSAPP", "CORREO"].includes(delivery.canal)) return "PENDIENTE";
  const notification = await db.from("siat_9a_notificaciones").select("estado,envio_intentado_at,canal,destinatario_hmac").eq("factura_id", invoiceId).eq("operacion", "ANULACION").maybeSingle();
  if (notification.error) throw notification.error;
  if (!notification.data || notification.data.estado !== "PENDIENTE" || notification.data.envio_intentado_at || notification.data.canal !== delivery.canal) return "PENDIENTE";
  const hmacKey = Deno.env.get("SIAT_NOTIFICACION_HMAC_KEY") ?? "";
  const recipient = normalizeRecipient(delivery.canal, delivery.destinatario);
  const digest = await recipientHmac(hmacKey, delivery.canal, recipient);
  if (digest !== notification.data.destinatario_hmac) return "PENDIENTE";
  const cancellationTemplate = Deno.env.get("WHATSAPP_CANCELLATION_TEMPLATE") ?? "";
  const wa = { token: Deno.env.get("WHATSAPP_ACCESS_TOKEN") ?? "", phoneId: Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "",
    version: Deno.env.get("WHATSAPP_GRAPH_VERSION") ?? "", template: cancellationTemplate,
    language: Deno.env.get("WHATSAPP_TEMPLATE_LANGUAGE") ?? "" };
  const apiKey = Deno.env.get("RESEND_API_KEY") ?? ""; const from = Deno.env.get("SIAT_EMAIL_FROM") ?? "";
  if (delivery.canal === "WHATSAPP" ? Deno.env.get("SIAT_WHATSAPP_AUTO_HABILITADO") !== "true" || !whatsappConfigured(wa) || !/^[a-z0-9_]+$/.test(cancellationTemplate) : !apiKey.trim() || !from.trim()) return "PENDIENTE";

  const config = await repository.configuration();
  const catalog = await db.from("siat_catalogos").select("id").eq("codigo", "MOTIVOS_ANULACION").eq("version_normativa", "SIAT_VIGENTE").eq("estado", "VIGENTE").maybeSingle();
  if (catalog.error || !catalog.data) throw new Error("AVISO_MOTIVO_NO_DISPONIBLE");
  const item = await db.from("siat_catalogo_items").select("descripcion").eq("catalogo_id", catalog.data.id)
    .eq("codigo", String(invoice.motivo_anulacion_codigo ?? "")).eq("activo", true).maybeSingle();
  if (item.error || !item.data) throw new Error("AVISO_MOTIVO_NO_DISPONIBLE");
  const motivo = String(item.data.descripcion ?? "").trim();
  const text = buildEmailNotice({ operation: "ANULACION", invoice, config, motivo });
  const reserved = await db.rpc("siat_9a_reservar_aviso_automatico", { p_factura: invoiceId, p_actor: actor,
    p_canal: delivery.canal, p_destino_hmac: digest });
  if (reserved.error || !reserved.data) throw reserved.error ?? new Error("AVISO_RESERVA_NO_DISPONIBLE");
  try {
    const providerId = delivery.canal === "WHATSAPP"
      ? await sendWhatsAppCancellationNotice(wa, cancellationTemplate, recipient, { issuer: String(config.razon_social), invoiceNumber: String(invoice.numero_factura), cuf: String(invoice.cuf), reason: motivo })
      : await sendResendEmail({ apiKey, from, to: recipient, text, attempt: String(reserved.data), subject: `Anulación de factura ${invoice.numero_factura} · PILOTO` });
    const confirmed = await db.rpc("siat_9a_confirmar_aviso_automatico", { p_intento: reserved.data, p_actor: actor,
      p_evidencia_hash: await sha256Hex(new TextEncoder().encode(providerId)) });
    return confirmed.error || confirmed.data !== "ENVIADA" ? "INCIERTA" : "ENVIADA";
  } catch { return "INCIERTA"; } // Nunca se reintenta automáticamente tras reservar un intento.
}
