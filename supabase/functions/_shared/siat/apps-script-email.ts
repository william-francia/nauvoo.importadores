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

const providerStatuses = ["CONFIGURATION", "EXPIRED", "SIGNATURE", "PAYLOAD", "PDF", "QUOTA", "REPLAY"] as const;
type ProviderStatus = typeof providerStatuses[number];

export class AppsScriptEmailError extends Error {
  constructor(public readonly code: string, public readonly definitiveNoSend: boolean, public readonly httpStatus?: number) {
    super(code);
  }
}

export function appsScriptEmailConfigured(config: AppsScriptEmailConfig): boolean {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(config.url)
    && config.hmacKey.length >= 32;
}

function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

async function signedPost(config: AppsScriptEmailConfig, body: string, transport: typeof fetch, now: number, nonce: string) {
  if (!appsScriptEmailConfigured(config)) throw new AppsScriptEmailError("CORREO_APPS_SCRIPT_CONFIGURACION_INVALIDA", true);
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
  } catch { throw new AppsScriptEmailError("CORREO_TRANSPORTE_INCIERTO", false); }
  const result = await response.json().catch(() => null) as { status?: unknown; receipt?: unknown } | null;
  const status = result?.status;
  if (typeof status === "string" && providerStatuses.includes(status as ProviderStatus))
    throw new AppsScriptEmailError(`CORREO_APPS_SCRIPT_${status}`, status !== "REPLAY", response.status);
  if (!response.ok || status !== "SENT" || typeof result.receipt !== "string"
    || !/^[0-9a-f-]{36}$/i.test(result.receipt))
    throw new AppsScriptEmailError("CORREO_RESPUESTA_INCIERTA", false, response.status);
  return result.receipt;
}

export async function probeAppsScriptEmail(config: AppsScriptEmailConfig, transport: typeof fetch = fetch,
  format: "ascii" | "raw-unicode" | "ascii-unicode" = "ascii"): Promise<{ connected: boolean; status: string; httpStatus?: number }> {
  // La firma es real; el cuerpo carece deliberadamente de destinatario y PDF.
  // El script debe rechazarlo como PAYLOAD antes de reservar o llamar a MailApp.
  try {
    const probe = { probe: "NO_EMAIL", text: format === "ascii" ? "safe" : "Factura electrónica" };
    const body = format === "ascii-unicode" ? asciiJson(probe) : JSON.stringify(probe);
    await signedPost(config, body, transport, Date.now(), crypto.randomUUID());
    return { connected: false, status: "RESPUESTA_INESPERADA" };
  } catch (error) {
    if (error instanceof AppsScriptEmailError)
      return { connected: error.code === "CORREO_APPS_SCRIPT_PAYLOAD", status: error.code, httpStatus: error.httpStatus };
    return { connected: false, status: "CORREO_RESPUESTA_INCIERTA" };
  }
}

export async function sendAppsScriptInvoice(config: AppsScriptEmailConfig, input: {
  deliveryId: string; to: string; pdf: Uint8Array; filename: string;
}, transport: typeof fetch = fetch, now = Date.now(), nonce = crypto.randomUUID()): Promise<string> {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.to)
    || !/^[0-9a-f-]{36}$/i.test(input.deliveryId) || input.pdf.length < 4 || input.pdf.length > 8_000_000
    || new TextDecoder().decode(input.pdf.slice(0, 4)) !== "%PDF")
    throw new AppsScriptEmailError("CORREO_APPS_SCRIPT_DATOS_INVALIDOS", true);
  const body = asciiJson({ deliveryId: input.deliveryId, to: input.to, subject: INVOICE_EMAIL_SUBJECT,
    text: INVOICE_EMAIL_BODY, filename: input.filename, pdfBase64: toBase64(input.pdf) });
  return signedPost(config, body, transport, now, nonce);
}
