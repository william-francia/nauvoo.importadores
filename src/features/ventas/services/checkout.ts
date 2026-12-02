import { supabase } from "../../../lib/supabase";
import { normalizeCustomerPhone } from "../../../lib/bolivian-phone";
import type { RegistrarVentaInput } from "../types/ventas.types";
export type CanalEntrega = "NINGUNO" | "CORREO" | "WHATSAPP";
export type EntregaVenta = { canal: CanalEntrega; destinatario: string; consentimiento: boolean };
export function whatsappRecipient(phone: string | null | undefined): string | null {
  try {
    const normalized = normalizeCustomerPhone(phone);
    return normalized && (!normalized.startsWith("+591") || /^\+591[67]\d{7}$/.test(normalized)) ? normalized : null;
  } catch { return null; }
}
export function canalInicial(cliente: { correo?: string | null; telefono?: string | null } | null): CanalEntrega {
  return whatsappRecipient(cliente?.telefono) ? "WHATSAPP" : cliente?.correo?.trim() ? "CORREO" : "NINGUNO";
}
export type CheckoutResult = { ventaId: string; facturaId: string; estadoFiscal: string; codigoEstado: number | null; transaccion: boolean | null; recepcionPersistida: boolean; motivoFiscal?: string | null; entrega: string };
export function mensajeCheckout(result: CheckoutResult) {
  const validada = result.estadoFiscal === "VALIDADA" && result.codigoEstado === 908 && result.transaccion === true && result.recepcionPersistida;
  if (validada) return result.entrega === "CONFIGURACION_PENDIENTE"
    ? "Venta registrada y factura emitida correctamente, validada por el SIN. Entrega pendiente: proveedor de mensajes no configurado. Descargue el PDF desde Gestión de ventas."
    : `Venta registrada y factura emitida correctamente. Entrega: ${result.entrega}.`;
  const noEncontrada = result.codigoEstado === 902 && /(?:924|946|no existe|no encontr)/i.test(result.motivoFiscal ?? "");
  const detalle = noEncontrada ? "El SIN no encontró la factura al consultar su estado; la recepción inicial no fue confirmada."
    : result.motivoFiscal?.trim() || `Estado fiscal: ${result.estadoFiscal}.`;
  return `Venta registrada, pero factura NO validada. ${detalle} No vuelva a registrar esta venta; consulte Gestión de facturas.`;
}
export async function confirmarVentaFiscal(venta: RegistrarVentaInput, entrega: EntregaVenta, idempotencia: string): Promise<CheckoutResult> {
  const { data, error } = await supabase.functions.invoke("siat-gateway", { body: { action: "checkout-sale", confirmacion: true, venta, entrega, idempotencia } });
  if (error) {
    const response = (error as { context?: Response }).context;
    const detail = response instanceof Response ? await response.clone().json().catch(() => null) : null;
    const message = detail?.error;
    throw new Error(message === "DESTINATARIO_WHATSAPP_INVALIDO" || message === "DESTINATARIO_WHATSAPP_REQUIERE_CODIGO_PAIS"
      ? "El WhatsApp del cliente debe ser un celular boliviano de 8 dígitos o un número internacional con código de país. Corrígelo antes de confirmar."
      : message ?? "No se pudo confirmar el resultado. Conserve la solicitud y consulte Gestión de ventas antes de reintentar.");
  }
  if (!data?.ventaId || !data?.facturaId) throw Error("Resultado incompleto: consulte Gestión de ventas antes de reintentar.");
  return data as CheckoutResult;
}
