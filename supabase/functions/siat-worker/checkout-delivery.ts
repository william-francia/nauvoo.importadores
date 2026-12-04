import { SiatRepository } from "../_shared/siat/repository.ts";
import { toBase64, sha256Hex } from "../_shared/siat/encoding.ts";
import { originalSignedXml } from "../_shared/siat/fiscal-document.ts";
import { sendResendEmail } from "../_shared/siat/notification-email.ts";
import { normalizeRecipient } from "../_shared/siat/notification-evidence.ts";
import { sendWhatsAppDocument, whatsappConfigured } from "../_shared/siat/whatsapp-document.ts";
import { AppsScriptEmailError, appsScriptEmailConfigured, sendAppsScriptInvoice, INVOICE_EMAIL_SUBJECT, INVOICE_EMAIL_BODY } from "../_shared/siat/apps-script-email.ts";

export async function deliverCheckout(repository: SiatRepository, invoiceId: string, mode: "template" | "document-window" = "template") {
  const db = repository.db;
  const record = await db.from("siat_checkout_ventas").select("*").eq("factura_id", invoiceId).maybeSingle();
  if (record.error) throw record.error;
  const delivery = record.data;
  if (!delivery || !["PENDIENTE", "CONFIGURACION_PENDIENTE"].includes(delivery.entrega_estado) || !delivery.consentimiento || delivery.canal === "NINGUNO") return;
  const invoice = await repository.invoice(invoiceId);
  if (invoice.ambiente !== "PRUEBAS" || invoice.estado_fiscal !== "VALIDADA" || invoice.codigo_estado !== 908 || invoice.transaccion !== true || !invoice.codigo_recepcion || !invoice.pdf_storage_path || !invoice.xml_storage_path || !invoice.xml_hash || invoice.xml_firmado !== true) return;
  const wa = { token: Deno.env.get("WHATSAPP_ACCESS_TOKEN") ?? "", phoneId: Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "", version: Deno.env.get("WHATSAPP_GRAPH_VERSION") ?? "", template: Deno.env.get("WHATSAPP_INVOICE_TEMPLATE") ?? "", language: Deno.env.get("WHATSAPP_TEMPLATE_LANGUAGE") ?? "" };
  const apiKey = Deno.env.get("RESEND_API_KEY") ?? "", from = Deno.env.get("SIAT_EMAIL_FROM") ?? "";
  const mailApp = { url: Deno.env.get("SIAT_MAILAPP_URL") ?? "", hmacKey: Deno.env.get("SIAT_MAILAPP_HMAC_KEY") ?? "" };
  const whatsappAllowed = mode === "document-window" || Deno.env.get("SIAT_WHATSAPP_AUTO_HABILITADO") === "true";
  if (delivery.canal === "WHATSAPP" ? !whatsappAllowed || (mode === "template" ? !whatsappConfigured(wa) : !wa.token.trim() || !/^\d+$/.test(wa.phoneId) || !/^v\d+\.\d+$/.test(wa.version))
    : !(apiKey.trim() && from.trim()) && !appsScriptEmailConfigured(mailApp)) {
    await db.from("siat_checkout_ventas").update({ entrega_estado: "CONFIGURACION_PENDIENTE" }).eq("id", delivery.id).in("entrega_estado", ["PENDIENTE", "CONFIGURACION_PENDIENTE"]); return;
  }
  const pdf = await db.storage.from("siat-documentos").download(String(invoice.pdf_storage_path));
  const gzip = await db.storage.from("siat-documentos").download(String(invoice.xml_storage_path));
  if (pdf.error || gzip.error || !pdf.data || !gzip.data) throw Error("ENTREGA_DOCUMENTO_NO_DISPONIBLE");
  await originalSignedXml(new Uint8Array(await gzip.data.arrayBuffer()), String(invoice.xml_hash));
  const bytes = new Uint8Array(await pdf.data.arrayBuffer());
  const recipient = normalizeRecipient(delivery.canal, delivery.destinatario);
  const claimed = await db.from("siat_checkout_ventas").update({ entrega_estado: "ENVIANDO", entrega_at: new Date().toISOString(), entrega_error_codigo: null }).eq("id", delivery.id).in("entrega_estado", ["PENDIENTE", "CONFIGURACION_PENDIENTE"]).select("id").maybeSingle();
  if (claimed.error) throw claimed.error;
  if (!claimed.data) return;
  try {
    const filename = `factura-${invoice.numero_factura}.pdf`;
    const provider = delivery.canal === "WHATSAPP"
      ? await sendWhatsAppDocument(wa, recipient, bytes, filename, true, fetch, mode)
      : apiKey.trim() && from.trim()
        ? await sendResendEmail({ apiKey, from, to: recipient, attempt: delivery.id, idempotencyPrefix: "siat-documento", subject: INVOICE_EMAIL_SUBJECT, text: INVOICE_EMAIL_BODY, attachments: [{ filename, content: toBase64(bytes) }] })
        : await sendAppsScriptInvoice(mailApp, { deliveryId: String(delivery.id), to: recipient, pdf: bytes, filename });
    const saved = await db.from("siat_checkout_ventas").update({ entrega_estado: "ENVIADA", entrega_evidencia: await sha256Hex(new TextEncoder().encode(provider)), entrega_at: new Date().toISOString() }).eq("id", delivery.id).eq("entrega_estado", "ENVIANDO").select("id").maybeSingle();
    if (saved.error || !saved.data) throw saved.error ?? Error("ENTREGA_PERSISTENCIA_INCIERTA");
    try {
      await repository.audit(invoiceId, "ENTREGA_CHECKOUT_CONFIRMADA", "ENVIANDO", "ENVIADA", { entregaId: delivery.id, canal: delivery.canal });
    } catch { console.error("checkout delivery audit failed", { deliveryId: delivery.id }); }
  } catch (error) {
    const providerError = error instanceof AppsScriptEmailError ? error : null;
    const code = providerError?.code ?? "ENTREGA_RESULTADO_INCIERTO";
    console.error("checkout delivery failed", { deliveryId: delivery.id, code, httpStatus: providerError?.httpStatus ?? null });
    await db.from("siat_checkout_ventas").update({
      entrega_estado: providerError?.definitiveNoSend ? "CONFIGURACION_PENDIENTE" : "INCIERTA",
      entrega_error_codigo: code,
    }).eq("id", delivery.id).eq("entrega_estado", "ENVIANDO");
    try {
      await repository.audit(invoiceId, "ENTREGA_CHECKOUT_FALLIDA", "ENVIANDO",
        providerError?.definitiveNoSend ? "CONFIGURACION_PENDIENTE" : "INCIERTA",
        { entregaId: delivery.id, canal: delivery.canal, codigo: code, httpStatus: providerError?.httpStatus ?? null }, "FALLIDO");
    } catch { console.error("checkout delivery audit failed", { deliveryId: delivery.id }); }
    // Fallo de entrega no modifica factura, venta ni provoca otro envío automático.
  }
}
