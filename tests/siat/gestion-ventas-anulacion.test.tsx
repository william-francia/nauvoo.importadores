import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ capability: true, status: "VALIDADA" }));
vi.mock("../../src/lib/supabase", () => ({ supabase: {} }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    const key = queryKey[0];
    if (key === "siat-factura-detalle") return { data: {
      ambiente: "PRUEBAS", estadoFiscal: state.status, codigoEstado: 908,
      transaccion: true, codigoRecepcion: "RECIBIDA", auditoria: [],
    }, isLoading: false };
    if (key === "siat-9a-capacidades") return { data: { cancelacion: state.capability }, isLoading: false };
    if (key === "siat-9a-notificaciones") return { data: { notificaciones: [] }, isLoading: false };
    if (key === "siat-motivos-anulacion") return { data: [{ codigo: 1, descripcion: "FACTURA MAL EMITIDA" }], isLoading: false };
    return { data: { }, isLoading: false };
  },
}));
vi.mock("../../src/features/facturas/components/FiscalEvidencePanel", () => ({ default: () => null }));
import FiscalOperationModal from "../../src/features/ventas/components/gestion/FiscalOperationModal";
import type { FacturaSiatResumen } from "../../src/features/facturas/types/siat.types";

const invoice = { id: "e4eff108-9246-443d-b537-b3a708b9875b", ventaId: "v1", numeroFactura: "10", fechaEmision: "2026-12-02T16:09:49.443482+00:00", cliente: "Comprador", estadoFiscal: "VALIDADA", ambiente: "PRUEBAS" } as FacturaSiatResumen;
beforeEach(() => { state.capability = true; state.status = "VALIDADA"; });

describe("Anulación desde Gestión de ventas", () => {
  it("muestra solo motivo y declaración, con fecha de Bolivia", () => {
    const html = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(html).toContain("Motivo de la anulación");
    expect(html).toContain("declaración jurada");
    expect(html).not.toContain("Preparar destinatario");
    expect(html).not.toContain("Fecha y hora declaradas");
    expect(html).toContain("02/12/2026 12:09:49");
    expect(html).not.toContain("Gestión de facturas");
  });
  it("no exige un paso separado de destinatario y conserva la habilitación fiscal", () => {
    const ready = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(ready).not.toContain("Destinatario WHATSAPP preparado");
    expect(ready).not.toContain("Prepare aquí");
    state.capability = false;
    const blocked = renderToStaticMarkup(<FiscalOperationModal factura={invoice} kind="cancel" onClose={() => {}} onNotice={() => {}} />);
    expect(blocked).toContain("anulación en PRUEBAS está deshabilitada");
  });
  it("explica el bloqueo oficial de reversión y no presenta un botón activo", () => {
    state.status = "ANULADA";
    const html = renderToStaticMarkup(<FiscalOperationModal factura={{ ...invoice, estadoFiscal: "ANULADA" }} kind="reverse" onClose={() => {}} onNotice={() => {}} />);
    expect(html).toContain("Etapa XI");
    expect(html).toContain("3011");
    expect(html).toContain("Reversión no habilitada</button>");
    expect(html).toContain('disabled=""');
  });
});
