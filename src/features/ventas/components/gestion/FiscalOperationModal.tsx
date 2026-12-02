import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listarMotivosAnulacion, obtenerConfiguracionSiat, obtenerContactoCompradorFactura, obtenerFacturaSiat } from "../../../facturas/services/siat.service";
import { guardarNotificacion9A, obtenerCapacidades9A, obtenerNotificaciones9A, solicitarAnulacionSiat, solicitarReversionSiat } from "../../../facturas/services/siat.gateway.service";
import { prepararAvisoFiscal } from "../../../facturas/services/aviso-fiscal.service";
import FiscalEvidencePanel from "../../../facturas/components/FiscalEvidencePanel";
import { whatsappRecipient } from "../../services/checkout";
import type { FacturaSiatResumen } from "../../../facturas/types/siat.types";

const protectedInvoices = new Set(["c2279bbb-e851-468b-afe6-8ebf0b436d28", "08dd889e-f2f7-4acb-be2e-2f911aae9919"]);
type Channel = "WHATSAPP" | "CORREO";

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
  factura: FacturaSiatResumen; kind: "cancel" | "reverse"; onClose: () => void; onNotice: (text: string) => void;
}) {
  const client = useQueryClient();
  const [motivo, setMotivo] = useState("");
  const [noDdjj, setNoDdjj] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [requested, setRequested] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [channel, setChannel] = useState<Channel>("WHATSAPP");
  const [recipient, setRecipient] = useState("");
  const [recipientEdited, setRecipientEdited] = useState(false);
  const [recipientConfirmed, setRecipientConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const idempotency = useRef(crypto.randomUUID());
  const detail = useQuery({ queryKey: ["siat-factura-detalle", factura.id], queryFn: () => obtenerFacturaSiat(factura.id), refetchInterval: requested ? 5000 : false });
  const capabilities = useQuery({ queryKey: ["siat-9a-capacidades"], queryFn: obtenerCapacidades9A, staleTime: 0, retry: false });
  const notices = useQuery({ queryKey: ["siat-9a-notificaciones", factura.id], queryFn: () => obtenerNotificaciones9A(factura.id), enabled: kind === "cancel", retry: false });
  const motives = useQuery({ queryKey: ["siat-motivos-anulacion"], queryFn: listarMotivosAnulacion, enabled: kind === "cancel" });
  const contact = useQuery({ queryKey: ["siat-contacto-comprador", factura.ventaId], queryFn: () => obtenerContactoCompradorFactura(factura.ventaId), enabled: kind === "cancel" && Boolean(factura.ventaId), retry: false });
  const issuer = useQuery({ queryKey: ["siat-configuracion"], queryFn: obtenerConfiguracionSiat, enabled: requested });
  const current = detail.data;
  const protectedInvoice = protectedInvoices.has(factura.id.toLowerCase());
  const validInvoice = !protectedInvoice && current?.ambiente === "PRUEBAS" && !current.auditoria.some(item => item.accion === "REVERSION_ANULACION") &&
    (kind === "cancel" ? current.estadoFiscal === "VALIDADA" && current.codigoEstado === 908 && current.transaccion === true && Boolean(current.codigoRecepcion)
      : current.estadoFiscal === "ANULADA");
  const enabled = kind === "cancel" ? capabilities.data?.cancelacion === true : capabilities.data?.reversion === true;
  const destination = notices.data?.notificaciones.find(item => item.operacion === "ANULACION");
  const destinationReady = destination?.estado === "PENDIENTE" && !destination.envio_intentado_at;
  const eligible = validInvoice && enabled && (kind === "reverse" || destinationReady);
  const suggestedPhone = whatsappRecipient(contact.data?.telefono);
  const suggestedEmail = contact.data?.correo?.trim() ?? "";
  const selectedRecipient = recipientEdited ? recipient : channel === "WHATSAPP" ? suggestedPhone ?? "" : suggestedEmail;
  const contactValid = channel === "WHATSAPP" ? Boolean(whatsappRecipient(selectedRecipient)) : /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(selectedRecipient.trim());
  const reason = protectedInvoice ? "Esta factura piloto está protegida y no admite esta operación."
    : detail.isLoading || capabilities.isLoading || (kind === "cancel" && notices.isLoading) ? "Comprobando estado fiscal, permisos y notificación…"
    : detail.error ? "No se pudo consultar la factura. Actualice e inténtelo de nuevo."
    : capabilities.error ? "No se pudo verificar la habilitación fiscal. Revise la conexión y su sesión administrativa."
    : notices.error && kind === "cancel" ? "No se pudo consultar la notificación. Revise la conexión y vuelva a abrir el modal."
    : motives.error && kind === "cancel" ? "No se pudo cargar el catálogo oficial de motivos. Actualice antes de anular."
    : current?.estadoFiscal === "REVERTIDA" || current?.auditoria.some(item => item.accion === "REVERSION_ANULACION") ? "Esta factura ya fue revertida y no puede volver a anularse."
    : !validInvoice ? kind === "cancel" ? "La factura debe estar VALIDADA con respuesta oficial 908 y código de recepción. Revise Gestión de facturas." : "Solo una factura ANULADA puede solicitar reversión."
    : !enabled ? kind === "cancel" ? "La anulación en PRUEBAS está deshabilitada. Administración debe habilitar el control fiscal existente." : "La reversión sigue bloqueada hasta confirmar su habilitación oficial."
    : kind === "cancel" && !destinationReady ? destination?.envio_intentado_at ? "Existe un intento de notificación incierto. Requiere revisión administrativa antes de continuar." : "Prepare aquí un destinatario real del comprador para la notificación privada." : "";
  const formHint = eligible && kind === "cancel" && !confirm && !motivo ? "Seleccione un motivo oficial de anulación."
    : eligible && kind === "cancel" && !confirm && !noDdjj ? "Confirme que la factura no fue utilizada en una declaración jurada." : "";

  async function prepareRecipient() {
    if (preparing || !validInvoice || !enabled || !contactValid || !recipientConfirmed || destination?.envio_intentado_at) return;
    setPreparing(true); setError(""); setMessage("");
    try {
      await guardarNotificacion9A({ facturaId: factura.id, operacion: "ANULACION", canal: channel, destinatario: selectedRecipient, etapa: "PREPARAR" });
      await client.invalidateQueries({ queryKey: ["siat-9a-notificaciones", factura.id] });
      setConfirm(false);
      setMessage("Destinatario protegido y pendiente. Aún no se envió ninguna notificación.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo preparar el destinatario."); }
    finally { setPreparing(false); }
  }

  async function submit() {
    if (lock.current || attempted || !eligible || (kind === "cancel" && (!motivo || !noDdjj))) return;
    if (kind === "cancel" && !confirm) { setConfirm(true); return; }
    lock.current = true; setBusy(true); setAttempted(true); setError("");
    try {
      // El backend vuelve a comprobar estado, plazo, permisos, motivo, CUIS/CUFD e idempotencia.
      const result = kind === "cancel"
        ? await solicitarAnulacionSiat(factura.id, Number(motivo), idempotency.current, noDdjj, null, null)
        : await solicitarReversionSiat(factura.id, idempotency.current, null, null);
      await Promise.all([client.invalidateQueries({ queryKey: ["siat-facturas"] }), client.invalidateQueries({ queryKey: ["siat-factura-detalle", factura.id] })]);
      const notice = `Solicitud registrada: ${result.estado}. ${result.worker?.failures.length ? "El resultado requiere revisión; no repita la solicitud." : "Espere la respuesta oficial; la solicitud no confirma aún la operación fiscal."}`;
      setMessage(notice); onNotice(notice); setRequested(true);
    } catch (cause) {
      setError((cause instanceof Error ? cause.message : "Resultado incierto.") + " Revise el estado fiscal antes de otro intento.");
      await client.invalidateQueries({ queryKey: ["siat-facturas"] });
    } finally { setBusy(false); lock.current = false; }
  }

  const reasonText = motives.data?.find(item => String(item.codigo) === motivo)?.descripcion ?? current?.motivoAnulacion ?? null;
  const aviso = current?.estadoFiscal === "ANULADA" && issuer.data
    ? prepararAvisoFiscal({ estadoFiscal: "ANULADA", numeroFactura: current.numeroFactura, cuf: current.cuf, motivo: reasonText, emisor: issuer.data.razonSocial, nitEmisor: issuer.data.nit }) : null;

  return <div className="gestion-modal-backdrop"><section className="gestion-modal gestion-modal--sin" role="dialog" aria-modal="true" aria-labelledby="fiscal-operation-title">
    <header className="gestion-modal__header"><h2 id="fiscal-operation-title">{confirm ? "Confirmación" : kind === "cancel" ? "Anular documento" : "Revertir documento"}</h2><button type="button" disabled={busy} onClick={onClose} aria-label="Cerrar">×</button></header>
    <div className="gestion-modal__body"><p>{confirm ? `¿Está seguro de que desea ${kind === "cancel" ? "anular" : "revertir"} este documento?` : kind === "reverse" ? "¿Está seguro de que desea revertir este documento?" : "Seleccione el motivo oficial de anulación."}</p>
      <p><strong>Nro. factura:</strong> {factura.numeroFactura}<br/><strong>Cliente:</strong> {factura.cliente}<br/><strong>Fecha de emisión:</strong> {fechaEmisionBolivia(factura.fechaEmision)}</p>
      {!confirm && !requested && kind === "cancel" && <><label className="gestion-field"><span>Motivo de la anulación</span><select value={motivo} onChange={e => setMotivo(e.target.value)}><option value="">Seleccione motivo</option>{motives.data?.map(item => <option key={item.codigo} value={item.codigo}>{item.descripcion}</option>)}</select></label><label><input type="checkbox" checked={noDdjj} onChange={e => setNoDdjj(e.target.checked)}/> Declaro que esta factura no fue utilizada en una declaración jurada.</label>
        {validInvoice && enabled && !destinationReady && !destination?.envio_intentado_at && <div className="gestion-fiscal-destination"><strong>Notificación privada al comprador</strong><p>El SIN exige informar la anulación por correo u otro medio electrónico privado, indicando CUF, número y motivo. Preparar el destinatario no envía el aviso.</p>
          <label className="gestion-field"><span>Canal manual</span><select value={channel} onChange={e => { setChannel(e.target.value as Channel); setRecipient(""); setRecipientEdited(false); setRecipientConfirmed(false); }}><option value="WHATSAPP">WhatsApp</option><option value="CORREO">Correo electrónico</option></select></label>
          <label className="gestion-field"><span>Destinatario real del comprador</span><input type={channel === "CORREO" ? "email" : "tel"} value={selectedRecipient} onChange={e => { setRecipient(e.target.value); setRecipientEdited(true); setRecipientConfirmed(false); }} placeholder={channel === "WHATSAPP" ? "+591XXXXXXXX" : "correo@ejemplo.com"}/></label>
          {contact.error && <p role="status">No se pudo precargar el contacto. Ingrese un destinatario real y verifíquelo.</p>}
          <label><input type="checkbox" checked={recipientConfirmed} onChange={e => setRecipientConfirmed(e.target.checked)}/> Confirmo que este destino pertenece al comprador y conservaré evidencia del envío.</label>
          <button type="button" className="gestion-button gestion-button--outline" disabled={preparing || !contactValid || !recipientConfirmed} onClick={() => { void prepareRecipient(); }}>{preparing ? "Preparando…" : "Preparar destinatario"}</button>
        </div>}
        {destinationReady && <p role="status">Destinatario {destination.canal} preparado ({destination.destinatario_mascara}). La notificación sigue pendiente de envío.</p>}
      </>}
      {kind === "reverse" && <p className="gestion-notification gestion-notification--warning"><strong>Advertencia.</strong> Una vez revertida la anulación del documento, ya no podrá volver a anularlo.</p>}
      {requested && current?.estadoFiscal === "ANULADA" && <FiscalEvidencePanel facturaId={factura.id} estado={current.estadoFiscal} avisoAnulacion={aviso} avisoReversion={null} correoAutomatico={capabilities.data?.correoAutomatico === true} initialChannel={destination?.canal === "CORREO" ? "CORREO" : "WHATSAPP"} initialRecipient={selectedRecipient} />}
      {reason && !requested && <p role="status" className="gestion-form-error">{reason}</p>}{formHint && <p role="status">{formHint}</p>}{message && <p role="status">{message}</p>}{error && <p role="alert" className="gestion-form-error">{error}</p>}
    </div><footer className="gestion-modal__footer"><button type="button" className="gestion-button gestion-button--ghost" disabled={busy} onClick={onClose}>{requested ? "Cerrar" : "Cancelar"}</button>{!requested && <button type="button" className="gestion-button gestion-button--primary" disabled={!eligible || busy || attempted || (kind === "cancel" && !confirm && (!motivo || !noDdjj))} onClick={() => { void submit(); }}>{busy ? "Procesando…" : confirm ? "Confirmar" : kind === "cancel" ? "Anular documento" : "Revertir"}</button>}</footer>
  </section></div>;
}
