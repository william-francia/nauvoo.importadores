import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mail: vi.fn(), whatsapp: vi.fn(), env: {} as Record<string, string>,
  ProviderError: class extends Error {
    constructor(public readonly code: string, public readonly definitiveNoSend: boolean, public readonly httpStatus?: number) { super(code); }
  },
}));
vi.mock("../../supabase/functions/_shared/siat/apps-script-email", () => ({
  AppsScriptEmailError: mocks.ProviderError,
  appsScriptEmailConfigured: (value: { url: string; hmacKey: string }) => Boolean(value.url && value.hmacKey),
  sendAppsScriptInvoice: mocks.mail, INVOICE_EMAIL_SUBJECT: "Asunto", INVOICE_EMAIL_BODY: "Mensaje",
}));
vi.mock("../../supabase/functions/_shared/siat/whatsapp-document", () => ({
  whatsappConfigured: () => true, sendWhatsAppDocument: mocks.whatsapp,
}));
vi.mock("../../supabase/functions/_shared/siat/fiscal-document", () => ({ originalSignedXml: async () => new Uint8Array([1]) }));
import { deliverCheckout } from "../../supabase/functions/siat-worker/checkout-delivery";

const pdf = new TextEncoder().encode("%PDF-synthetic");
function fixture(canal: "WHATSAPP" | "CORREO", state = "VALIDADA") {
  const delivery = { id: "11111111-1111-4111-8111-111111111111", canal,
    destinatario: canal === "CORREO" ? "buyer@example.invalid" : "+59163257097", consentimiento: true, entrega_estado: "PENDIENTE" };
  const updates: string[] = [];
  const query = { select: () => query, eq: () => query, in: () => query,
    maybeSingle: async () => ({ data: delivery, error: null }), update: (value: { entrega_estado: string }) => { updates.push(value.entrega_estado); delivery.entrega_estado = value.entrega_estado; return query; } };
  const db = { from: () => query, storage: { from: () => ({ download: async () => ({ data: new Blob([pdf]), error: null }) }) } };
  const invoice = async () => ({ ambiente: "PRUEBAS", estado_fiscal: state, codigo_estado: 908, transaccion: true,
    codigo_recepcion: "receipt", pdf_storage_path: "own.pdf", xml_storage_path: "own.xml.gz", xml_hash: "hash", xml_firmado: true, numero_factura: 12 });
  return { repository: { db, invoice, audit: vi.fn(async () => undefined) }, updates, delivery };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.env = { SIAT_MAILAPP_URL: "https://script.google.com/macros/s/synthetic/exec", SIAT_MAILAPP_HMAC_KEY: "synthetic-key" };
  vi.stubGlobal("Deno", { env: { get: (name: string) => mocks.env[name] } });
  mocks.mail.mockResolvedValue("22222222-2222-4222-8222-222222222222");
});
describe("entrega automática del checkout", () => {
  it("no envía antes de validación fiscal 908", async () => {
    const { repository } = fixture("CORREO", "SIN_RESPUESTA");
    await deliverCheckout(repository as never, "invoice");
    expect(mocks.mail).not.toHaveBeenCalled();
  });
  it("mantiene WhatsApp automático apagado aunque exista proveedor", async () => {
    const { repository, updates } = fixture("WHATSAPP");
    await deliverCheckout(repository as never, "invoice");
    expect(updates).toContain("CONFIGURACION_PENDIENTE");
    expect(mocks.whatsapp).not.toHaveBeenCalled();
  });
  it("sin cuenta Gmail conectada conserva el correo pendiente", async () => {
    mocks.env = {};
    const { repository, updates } = fixture("CORREO");
    await deliverCheckout(repository as never, "invoice");
    expect(updates).toContain("CONFIGURACION_PENDIENTE");
    expect(mocks.mail).not.toHaveBeenCalled();
  });
  it("entrega únicamente el PDF propio por correo tras 908", async () => {
    const { repository, updates } = fixture("CORREO");
    await deliverCheckout(repository as never, "invoice");
    expect(mocks.mail).toHaveBeenCalledOnce();
    expect(mocks.mail.mock.calls[0][1]).toMatchObject({ to: "buyer@example.invalid", filename: "factura-12.pdf" });
    expect(updates).toContain("ENVIANDO"); expect(updates).toContain("ENVIADA");
    await deliverCheckout(repository as never, "invoice");
    expect(mocks.mail).toHaveBeenCalledOnce();
  });
  it("registra un rechazo explícito sin declarar un envío ni repetirlo", async () => {
    mocks.mail.mockRejectedValueOnce(new mocks.ProviderError("CORREO_APPS_SCRIPT_SIGNATURE", true, 200));
    const { repository, updates } = fixture("CORREO");
    await deliverCheckout(repository as never, "invoice");
    expect(updates).toContain("CONFIGURACION_PENDIENTE");
    expect(updates).not.toContain("ENVIADA");
    expect(repository.audit).toHaveBeenCalledWith("invoice", "ENTREGA_CHECKOUT_FALLIDA", "ENVIANDO", "CONFIGURACION_PENDIENTE",
      expect.objectContaining({ codigo: "CORREO_APPS_SCRIPT_SIGNATURE", httpStatus: 200 }), "FALLIDO");
  });
  it("mantiene incierto un fallo de transporte y no reenvía automáticamente", async () => {
    mocks.mail.mockRejectedValueOnce(new mocks.ProviderError("CORREO_TRANSPORTE_INCIERTO", false));
    const { repository, updates } = fixture("CORREO");
    await deliverCheckout(repository as never, "invoice");
    expect(updates).toContain("INCIERTA");
    await deliverCheckout(repository as never, "invoice");
    expect(mocks.mail).toHaveBeenCalledOnce();
  });
});
