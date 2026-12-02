import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ destinationReady: false, capability: true }));
vi.mock("../../src/lib/supabase", () => ({ supabase: {} }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    const key = queryKey[0];
    if (key === "siat-factura-detalle") return { data: {
      ambiente: "PRUEBAS", estadoFiscal: "VALIDADA", codigoEstado: 908,
      transaccion: true, codigoRecepcion: "RECIBIDA", auditoria: [],
    }, isLoading: false };
    if (key === "siat-9a-capacidades") return { data: { cancelacion: state.capability }, isLoading: false };
    if (key === "siat-9a-notificaciones") return { data: { notificaciones: state.destinationReady ? [{ operacion: "ANULACION", estado: "PENDIENTE", canal: "WHATSAPP", destinatario_mascara: "***97", envio_intentado_at: null }] : [] }, isLoading: false };
    if (key === "siat-contacto-comprador") return { data: { telefono: "63257097", correo: null }, isLoading: false };
    if (key === "siat-motivos-anulacion") return { data: [{ codigo: 1, descripcion: "FACTURA MAL EMITIDA" }], isLoading: false };
    return { data: { }, isLoading: false };
  },
}));
vi.mock("../../src/features/facturas/components/FiscalEvidencePanel", () => ({ default: () => null }));
import FiscalOperationModal from "../../src/features/ventas/components/gestion/FiscalOperationModal";
import type { FacturaSiatResumen } from "../../src/features/facturas/types/siat.types";

const invoice = { id: "e4eff108-9246-443d-b537-b3a708b9875b", ventaId: "v1", numeroFactura: "10", fechaEmision: "2026-12-02T16:09:49.443482+00:00", cliente: "Comprador", estadoFiscal: "VALIDADA", ambiente: "PRUEBAS" } as FacturaSiatResumen;
beforeEach(() => { state.destinationReady = false; state.capability = true; });

describe("Anulación desde Gestión de ventas", () => {
  it("muestra el contacto existente para preparar aviso sin marcarlo como enviado", () => {
    const html = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(html).toContain("+59163257097");
    expect(html).toContain("Preparar destinatario");
    expect(html).toContain("no envía el aviso");
    expect(html).toContain("02/12/2026 12:09:49");
    expect(html).not.toContain("Gestión de facturas");
  });
  it("permite continuar solo con destinatario pendiente y habilitación fiscal", () => {
    state.destinationReady = true;
    const ready = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(ready).toContain("Destinatario WHATSAPP preparado");
    expect(ready).not.toContain("Prepare aquí");
    state.capability = false;
    const blocked = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(blocked).toContain("anulación en PRUEBAS está deshabilitada");
  });
});
