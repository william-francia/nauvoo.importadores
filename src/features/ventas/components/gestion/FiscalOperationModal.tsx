import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listarMotivosAnulacion, obtenerFacturaSiat } from "../../../facturas/services/siat.service";
import { obtenerCapacidades9A, obtenerNotificaciones9A, solicitarAnulacionSiat, solicitarReversionSiat } from "../../../facturas/services/siat.gateway.service";
import type { FacturaSiatResumen } from "../../../facturas/types/siat.types";

const protectedInvoices = new Set(["c2279bbb-e851-468b-afe6-8ebf0b436d28", "08dd889e-f2f7-4acb-be2e-2f911aae9919"]);

function fechaEmisionBolivia(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Fecha no disponible";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/La_Paz", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("day")}/${part("month")}/${part("year")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

export default function FiscalOperationModal({ factura, kind, onClose, onNotice }: {
  factura: FacturaSiatResumen; kind: "cancel" | "reverse"; onClose: () => void; onNotice: (text: string, invoiceId: string) => void;
}) {
  const client = useQueryClient();
  const [motivo, setMotivo] = useState("");
  const [noDdjj, setNoDdjj] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const idempotency = useRef(crypto.randomUUID());
  const detail = useQuery({ queryKey: ["siat-factura-detalle", factura.id], queryFn: () => obtenerFacturaSiat(factura.id), refetchInterval: requested ? 5000 : false });
  const capabilities = useQuery({ queryKey: ["siat-9a-capacidades"], queryFn: obtenerCapacidades9A, staleTime: 0, retry: false });
  const notices = useQuery({ queryKey: ["siat-9a-notificaciones", factura.id], queryFn: () => obtenerNotificaciones9A(factura.id), enabled: requested && kind === "cancel", refetchInterval: requested ? 5000 : false, retry: false });
  const motives = useQuery({ queryKey: ["siat-motivos-anulacion"], queryFn: listarMotivosAnulacion, enabled: kind === "cancel" });
  const current = detail.data;
  const protectedInvoice = protectedInvoices.has(factura.id.toLowerCase());
  const validInvoice = !protectedInvoice && current?.ambiente === "PRUEBAS" && !current.auditoria.some(item => item.accion === "REVERSION_ANULACION") &&
    (kind === "cancel" ? current.estadoFiscal === "VALIDADA" && current.codigoEstado === 908 && current.transaccion === true && Boolean(current.codigoRecepcion)
      : current.estadoFiscal === "ANULADA");
  const enabled = kind === "cancel" ? capabilities.data?.cancelacion === true : capabilities.data?.reversion === true;
  const eligible = validInvoice && enabled && !motives.error;
  const reason = protectedInvoice ? "Esta factura piloto está protegida y no admite esta operación."
    : detail.isLoading || capabilities.isLoading ? "Comprobando estado fiscal y permisos…"
    : detail.error ? "No se pudo consultar la factura. Actualice e inténtelo de nuevo."
    : capabilities.error ? "No se pudo verificar la habilitación fiscal. Revise la conexión y su sesión administrativa."
    : motives.error && kind === "cancel" ? "No se pudo cargar el catálogo oficial de motivos. Actualice antes de anular."
    : current?.estadoFiscal === "REVERTIDA" || current?.auditoria.some(item => item.accion === "REVERSION_ANULACION") ? "Esta factura ya fue revertida y no puede volver a anularse."
    : !validInvoice ? kind === "cancel" ? "La factura debe estar VALIDADA con respuesta oficial 908 y código de recepción." : "Solo una factura ANULADA puede solicitar reversión."
    : !enabled ? kind === "cancel" ? "La anulación en PRUEBAS está deshabilitada. Administración debe habilitar el control fiscal existente." : "La capacidad de prueba de reversión en PILOTO está deshabilitada." : "";
  const notification = notices.data?.notificaciones.find(item => item.operacion === "ANULACION");
  const resultMessage = kind === "reverse" && current?.estadoFiscal === "REVERTIDA" ? "Reversión confirmada por el SIN (907). La factura vuelve a ser válida y no admite una nueva anulación."
    : kind === "reverse" && current?.estadoFiscal === "ANULADA" ? "Reversión no confirmada; consulte la respuesta oficial antes de otro intento."
    : current?.estadoFiscal === "ANULADA"
    ? `Anulación fiscal confirmada por el SIN (905). Notificación al comprador: ${notification?.estado === "ENVIADA" ? "aceptada por proveedor; entrega no confirmada" : notification?.estado === "ENTREGA_CONFIRMADA" ? "entrega confirmada" : "pendiente; no se registró ningún envío"}.`
    : current?.estadoFiscal === "ANULACION_PENDIENTE" ? "Solicitud de anulación registrada. Esperando respuesta oficial del SIN; no repita la operación."
    : current?.estadoFiscal === "VALIDADA" ? "Solicitud en procesamiento. Consulte el estado fiscal antes de otra acción."
    : "Revise el estado fiscal y la auditoría antes de cualquier otra acción.";

  async function submit() {
    if (lock.current || attempted || !eligible || (kind === "cancel" && (!motivo || !noDdjj))) return;
    if (kind === "cancel" && !confirm) { setConfirm(true); return; }
    lock.current = true; setBusy(true); setAttempted(true); setError("");
    try {
      // El gateway prepara el destino del checkout y la RPC vuelve a validar permisos, plazo e idempotencia.
      const result = kind === "cancel"
        ? await solicitarAnulacionSiat(factura.id, Number(motivo), idempotency.current, noDdjj, null, null)
        : await solicitarReversionSiat(factura.id, idempotency.current, null, null);
      await Promise.all([client.invalidateQueries({ queryKey: ["siat-facturas"] }), client.invalidateQueries({ queryKey: ["siat-factura-detalle", factura.id] })]);
      setRequested(true);
      onNotice(result.worker?.failures.length ? "La solicitud requiere revisión; no la repita." : "Solicitud fiscal registrada; esperando respuesta oficial del SIN.", factura.id);
    } catch (cause) {
      setError((cause instanceof Error ? cause.message : "Resultado incierto.") + " Revise el estado fiscal antes de otro intento.");
      await client.invalidateQueries({ queryKey: ["siat-facturas"] });
    } finally { setBusy(false); lock.current = false; }
  }

  return <div className="gestion-modal-backdrop"><section className="gestion-modal gestion-modal--sin" role="dialog" aria-modal="true" aria-labelledby="fiscal-operation-title">
    <header className="gestion-modal__header"><h2 id="fiscal-operation-title">{confirm ? "Confirmación" : kind === "cancel" ? "Anular documento" : "Revertir documento"}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Cerrar">×</button></header>
    <div className="gestion-modal__body"><p>{confirm ? `¿Está seguro de que desea ${kind === "cancel" ? "anular" : "revertir"} este documento?` : kind === "reverse" ? "¿Está seguro de que desea revertir este documento?" : "Seleccione el motivo oficial de anulación."}</p>
      <p><strong>Nro. factura:</strong> {factura.numeroFactura}<br/><strong>Cliente:</strong> {factura.cliente}<br/><strong>Fecha de emisión:</strong> {fechaEmisionBolivia(factura.fechaEmision)}</p>
      {!confirm && !requested && kind === "cancel" && <><label className="gestion-field"><span>Motivo de la anulación</span><select value={motivo} onChange={e => setMotivo(e.target.value)}><option value="">Seleccione motivo</option>{motives.data?.map(item => <option key={item.codigo} value={item.codigo}>{item.descripcion}</option>)}</select></label><label><input type="checkbox" checked={noDdjj} onChange={e => setNoDdjj(e.target.checked)}/> Declaro que esta factura no fue utilizada en una declaración jurada.</label></>}
      {kind === "reverse" && <p className="gestion-notification gestion-notification--warning"><strong>Advertencia.</strong> Una vez revertida la anulación, ya no podrá volver a anular este documento.</p>}
      {!requested && reason && <p role="status" className="gestion-form-error">{reason}</p>}
      {!requested && eligible && kind === "cancel" && !motivo && <p role="status">Seleccione un motivo oficial.</p>}
      {!requested && eligible && kind === "cancel" && motivo && !noDdjj && <p role="status">Confirme la declaración jurada.</p>}
      {requested && <p role="status">{resultMessage}</p>}
      {error && <p role="alert" className="gestion-form-error">{error}</p>}
    </div><footer className="gestion-modal__footer"><button type="button" className="gestion-button gestion-button--ghost" disabled={busy} onClick={onClose}>{requested ? "Cerrar" : "Cancelar"}</button>{!requested && <button type="button" className="gestion-button gestion-button--primary" disabled={!eligible || busy || attempted || (kind === "cancel" && !confirm && (!motivo || !noDdjj))} onClick={() => { void submit(); }}>{busy ? "Procesando…" : confirm ? "Confirmar" : kind === "cancel" ? "Anular documento" : enabled ? "Revertir" : "Reversión no habilitada"}</button>}</footer>
  </section></div>;
}
