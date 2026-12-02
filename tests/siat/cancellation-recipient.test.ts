import { describe, expect, it, vi } from "vitest";
import { prepareCancellationRecipient } from "../../supabase/functions/_shared/siat/cancellation-recipient";
import { recipientHmac } from "../../supabase/functions/_shared/siat/notification-evidence";

const invoiceId = "e4eff108-9246-443d-b537-b3a708b9875b";
const actor = "11111111-1111-4111-8111-111111111111";
const secret = "synthetic-hmac-key-with-more-than-32-bytes";

function fixture(options: { status?: string; consent?: boolean; existing?: string; recipient?: string } = {}) {
  const rpc = vi.fn().mockResolvedValue({ data: "PENDIENTE", error: null });
  const db = {
    from(table: string) {
      const record = table === "siat_9a_notificaciones"
        ? options.existing ? { estado: options.existing, envio_intentado_at: null } : null
        : { canal: "WHATSAPP", destinatario: options.recipient ?? "63257097", consentimiento: options.consent ?? true, venta_id: "sale" };
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: record, error: null }) };
      return query;
    }, rpc,
  };
  const repository = { db, invoice: async () => ({ ambiente: "PRUEBAS", estado_fiscal: options.status ?? "VALIDADA",
    codigo_estado: 908, transaccion: true, codigo_recepcion: "official", origen_fiscal: "VENTA", venta_id: "sale" }),
    checkoutInvoiceAllowed: async () => true };
  return { repository, rpc };
}

describe("preparación automática del comprador para anulación", () => {
  it("usa el consentimiento del checkout, normaliza WhatsApp y no declara envío", async () => {
    const { repository, rpc } = fixture();
    await prepareCancellationRecipient(repository as never, invoiceId, actor, secret);
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("siat_9a_guardar_notificacion", expect.objectContaining({
      p_factura: invoiceId, p_actor: actor, p_accion: "PREPARAR", p_canal: "WHATSAPP",
      p_destino_mascara: "***97", p_destino_hmac: await recipientHmac(secret, "WHATSAPP", "+59163257097"),
    }));
  });
  it("no duplica una preparación pendiente", async () => {
    const { repository, rpc } = fixture({ existing: "PENDIENTE" });
    await prepareCancellationRecipient(repository as never, invoiceId, actor, secret);
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([{ consent: false }, { status: "ANULADA" }, { recipient: "invalid" }])("bloquea datos no elegibles: %o", async options => {
    const { repository, rpc } = fixture(options);
    await expect(prepareCancellationRecipient(repository as never, invoiceId, actor, secret)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
});
