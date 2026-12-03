import { beforeEach, describe, expect, it, vi } from "vitest";
import { recipientHmac } from "../../supabase/functions/_shared/siat/notification-evidence";

const mocks = vi.hoisted(() => ({ send: vi.fn(), email: vi.fn(), env: {} as Record<string, string> }));
vi.mock("../../supabase/functions/_shared/siat/whatsapp-document", () => ({
  whatsappConfigured: (config: { token: string; phoneId: string; version: string; template: string; language: string }) =>
    Boolean(config.token && config.phoneId && config.version && config.template && config.language),
  sendWhatsAppCancellationNotice: mocks.send,
}));
vi.mock("../../supabase/functions/_shared/siat/notification-email", () => ({
  buildEmailNotice: () => "aviso", sendResendEmail: mocks.email,
}));
import { deliverCancellation } from "../../supabase/functions/siat-worker/cancellation-delivery";

const key = "synthetic-hmac-key-with-more-than-32-bytes";
const actor = "11111111-1111-4111-8111-111111111111";

async function fixture(options: { status?: string; attempt?: string | null } = {}) {
  const digest = await recipientHmac(key, "WHATSAPP", "+59163257097");
  const rpc = vi.fn().mockImplementation(async (name: string) => name === "siat_9a_reservar_aviso_automatico"
    ? { data: "22222222-2222-4222-8222-222222222222", error: null } : { data: "ENVIADA", error: null });
  const db = {
    rpc,
    from(table: string) {
      const data = table === "siat_checkout_ventas" ? { canal: "WHATSAPP", destinatario: "63257097", consentimiento: true, venta_id: "sale" }
        : table === "siat_9a_notificaciones" ? { estado: "PENDIENTE", envio_intentado_at: options.attempt ?? null, canal: "WHATSAPP", destinatario_hmac: digest }
        : table === "siat_catalogos" ? { id: "catalog" } : { descripcion: "FACTURA MAL EMITIDA" };
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data, error: null }) };
      return query;
    },
  };
  const repository = { db, invoice: async () => ({ ambiente: "PRUEBAS", origen_fiscal: "VENTA", estado_fiscal: options.status ?? "ANULADA",
    venta_id: "sale", numero_factura: 10, cuf: "CUF", motivo_anulacion_codigo: 1 }), checkoutInvoiceAllowed: async () => true,
    configuration: async () => ({ razon_social: "EMISOR", nit: "72229012" }) };
  return { repository, rpc };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = { SIAT_NOTIFICACION_HMAC_KEY: key };
  vi.stubGlobal("Deno", { env: { get: (name: string) => mocks.env[name] } });
  mocks.send.mockResolvedValue("wamid.synthetic");
});

describe("aviso posterior al 905", () => {
  it("sin proveedor conserva pendiente y no reserva ni envía", async () => {
    const { repository, rpc } = await fixture();
    expect(await deliverCancellation(repository as never, "invoice", actor)).toBe("PENDIENTE");
    expect(rpc).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
  });
  it("con proveedor reserva una vez, registra aceptación y no declara entrega", async () => {
    Object.assign(mocks.env, { SIAT_WHATSAPP_AUTO_HABILITADO: "true", WHATSAPP_ACCESS_TOKEN: "synthetic", WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_GRAPH_VERSION: "v24.0",
      WHATSAPP_CANCELLATION_TEMPLATE: "aviso_anulacion", WHATSAPP_TEMPLATE_LANGUAGE: "es" });
    const { repository, rpc } = await fixture();
    expect(await deliverCancellation(repository as never, "invoice", actor)).toBe("ENVIADA");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0][3]).toMatchObject({ issuer: "EMISOR", invoiceNumber: "10", cuf: "CUF", reason: "FACTURA MAL EMITIDA" });
  });
  it("una reserva ya intentada no reenvía", async () => {
    const { repository, rpc } = await fixture({ attempt: "2026-12-02T12:00:00Z" });
    expect(await deliverCancellation(repository as never, "invoice", actor)).toBe("PENDIENTE");
    expect(rpc).not.toHaveBeenCalled(); expect(mocks.send).not.toHaveBeenCalled();
  });
  it("ante error del proveedor conserva el resultado incierto sin segundo intento", async () => {
    Object.assign(mocks.env, { SIAT_WHATSAPP_AUTO_HABILITADO: "true", WHATSAPP_ACCESS_TOKEN: "synthetic", WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_GRAPH_VERSION: "v24.0",
      WHATSAPP_CANCELLATION_TEMPLATE: "aviso_anulacion", WHATSAPP_TEMPLATE_LANGUAGE: "es" });
    mocks.send.mockRejectedValue(new Error("timeout"));
    const { repository, rpc } = await fixture();
    expect(await deliverCancellation(repository as never, "invoice", actor)).toBe("INCIERTA");
    expect(rpc).toHaveBeenCalledOnce(); expect(mocks.send).toHaveBeenCalledOnce();
  });
});
