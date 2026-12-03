import { toBase64 } from "./encoding.ts";

export const INVOICE_EMAIL_SUBJECT = "Tu factura electrónica | NAUVOO IMPORTADORES";
export const INVOICE_EMAIL_BODY = `Estimado cliente:

Gracias por confiar en NAUVOO IMPORTADORES.

Adjuntamos la factura electrónica correspondiente a su compra.

Si tiene alguna consulta, puede comunicarse con nosotros al +591 62338838.

¡Gracias por su preferencia!

Atentamente,
NAUVOO IMPORTADORES.`;

export type AppsScriptEmailConfig = { url: string; hmacKey: string };

export function appsScriptEmailConfigured(config: AppsScriptEmailConfig): boolean {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(config.url)
    && config.hmacKey.length >= 32;
}

export async function sendAppsScriptInvoice(config: AppsScriptEmailConfig, input: {
  deliveryId: string; to: string; pdf: Uint8Array; filename: string;
}, transport: typeof fetch = fetch, now = Date.now(), nonce = crypto.randomUUID()): Promise<string> {
  if (!appsScriptEmailConfigured(config) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to)
    || !/^[0-9a-f-]{36}$/i.test(input.deliveryId) || input.pdf.length < 4 || input.pdf.length > 8_000_000
    || new TextDecoder().decode(input.pdf.slice(0, 4)) !== "%PDF") throw Error("CORREO_APPS_SCRIPT_DATOS_INVALIDOS");
  const body = JSON.stringify({ deliveryId: input.deliveryId, to: input.to, subject: INVOICE_EMAIL_SUBJECT,
    text: INVOICE_EMAIL_BODY, filename: input.filename, pdfBase64: toBase64(input.pdf) });
  const timestamp = String(now);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.hmacKey),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = [...new Uint8Array(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(`${timestamp}\n${nonce}\n${body}`)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  let response: Response;
  try {
    response = await transport(config.url, { method: "POST", redirect: "follow", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ timestamp, nonce, signature, body }) });
  } catch { throw Error("CORREO_RESULTADO_INCIERTO_REQUIERE_REVISION"); }
  const result = await response.json().catch(() => null) as { status?: unknown; receipt?: unknown } | null;
  if (!response.ok || result?.status !== "SENT" || typeof result.receipt !== "string"
    || !/^[0-9a-f-]{36}$/i.test(result.receipt)) throw Error("CORREO_RESULTADO_INCIERTO_REQUIERE_REVISION");
  return result.receipt;
}
