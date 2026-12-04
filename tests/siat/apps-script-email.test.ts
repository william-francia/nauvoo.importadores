import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHmac } from "node:crypto";
import { AppsScriptEmailError, INVOICE_EMAIL_BODY, INVOICE_EMAIL_SUBJECT, probeAppsScriptEmail, sendAppsScriptInvoice } from "../../supabase/functions/_shared/siat/apps-script-email.ts";

const secret = "synthetic-secret-with-at-least-32-characters";
const deliveryId = "11111111-1111-4111-8111-111111111111";
const nonce = "22222222-2222-4222-8222-222222222222";
const pdf = new TextEncoder().encode("%PDF-synthetic");

function script() {
  const values = new Map<string, string>();
  const sends: unknown[] = [];
  const context = {
    Date, JSON, String, Number, Object, Math, Error,
    Utilities: {
      computeHmacSha256Signature: (text: string, key: string) => [...createHmac("sha256", key).update(text).digest()].map(v => v > 127 ? v - 256 : v),
      base64Decode: (value: string) => [...Buffer.from(value, "base64")],
      newBlob: (bytes: number[], mime: string, name: string) => ({ bytes, mime, name }),
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key: string) => key === "SIAT_MAILAPP_HMAC_KEY" ? secret : values.get(key),
      setProperty: (key: string, value: string) => values.set(key, value),
      setProperties: (entries: Record<string, string>) => Object.entries(entries).forEach(([key, value]) => values.set(key, value)),
      getProperties: () => Object.fromEntries(values), deleteProperty: (key: string) => values.delete(key),
    }) },
    LockService: { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: (message: unknown) => { sends.push(message); } },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (text: string) => ({ text, setMimeType() { return this; } }) },
  };
  runInNewContext(readFileSync("scripts/siat-facturas-mailapp.gs", "utf8"), context);
  return { post: (value: unknown) => JSON.parse((context as typeof context & { doPost: (event: unknown) => { text: string } }).doPost({ postData: { contents: JSON.stringify(value) } }).text), sends };
}

describe("Factura por MailApp con HMAC", () => {
  it("comprueba URL y HMAC con un cuerpo que Apps Script rechaza antes de enviar", async () => {
    const app = script();
    const fetchMock = vi.fn(async (_url: string | URL | Request, options?: RequestInit) =>
      new Response(JSON.stringify(app.post(JSON.parse(String(options?.body)))), { status: 200 }));
    expect(await probeAppsScriptEmail({ url: "https://script.google.com/macros/s/synthetic/exec", hmacKey: secret }, fetchMock as typeof fetch))
      .toMatchObject({ connected: true, status: "CORREO_APPS_SCRIPT_PAYLOAD", httpStatus: 200 });
    expect(await probeAppsScriptEmail({ url: "https://script.google.com/macros/s/synthetic/exec", hmacKey: secret }, fetchMock as typeof fetch, "ascii-unicode"))
      .toMatchObject({ connected: true, status: "CORREO_APPS_SCRIPT_PAYLOAD", httpStatus: 200 });
    expect(app.sends).toHaveLength(0);
  });
  it("conserva el rechazo concreto del proveedor sin incluir el cuerpo", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: "SIGNATURE" }), { status: 200 }));
    const config = { url: "https://script.google.com/macros/s/synthetic/exec", hmacKey: secret };
    const input = { deliveryId, to: "buyer@example.invalid", pdf, filename: "factura-7.pdf" };
    await expect(sendAppsScriptInvoice(config, input, fetchMock as typeof fetch)).rejects.toMatchObject({
      code: "CORREO_APPS_SCRIPT_SIGNATURE", definitiveNoSend: true, httpStatus: 200,
    } satisfies Partial<AppsScriptEmailError>);
  });
  it("firma el PDF individual, acepta un envío y bloquea repetición", async () => {
    const app = script(); let envelope: Record<string, string> = {};
    const fetchMock = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      envelope = JSON.parse(String(options?.body));
      return new Response(JSON.stringify(app.post(envelope)), { status: 200 });
    });
    const config = { url: "https://script.google.com/macros/s/synthetic/exec", hmacKey: secret };
    const input = { deliveryId, to: "buyer@example.invalid", pdf, filename: "factura-7.pdf" };
    expect(await sendAppsScriptInvoice(config, input, fetchMock as typeof fetch)).toBe(deliveryId);
    expect(envelope.body).toMatch(/\\u00f3/i);
    expect(JSON.parse(envelope.body).subject).toBe(INVOICE_EMAIL_SUBJECT);
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]).toMatchObject({ to: input.to, subject: INVOICE_EMAIL_SUBJECT, body: INVOICE_EMAIL_BODY });
    expect(app.post(envelope).status).toBe("REPLAY");
    expect(app.sends).toHaveLength(1);
  });
  it("rechaza firma inválida y solicitudes vencidas sin enviar", async () => {
    const app = script(); const body = JSON.stringify({ deliveryId, to: "buyer@example.invalid", subject: INVOICE_EMAIL_SUBJECT,
      text: INVOICE_EMAIL_BODY, filename: "factura-7.pdf", pdfBase64: Buffer.from(pdf).toString("base64") });
    expect(app.post({ timestamp: String(Date.now()), nonce, signature: "0".repeat(64), body }).status).toBe("SIGNATURE");
    const expired = String(Date.now() - 600000);
    const signature = createHmac("sha256", secret).update(`${expired}\n${nonce}\n${body}`).digest("hex");
    expect(app.post({ timestamp: expired, nonce, signature, body }).status).toBe("EXPIRED");
    expect(app.sends).toHaveLength(0);
  });
});
