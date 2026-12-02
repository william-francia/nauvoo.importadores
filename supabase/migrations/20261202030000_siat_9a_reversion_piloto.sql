-- Nueva RPC aditiva: conserva el contrato v1 y habilita reversión solo con flag Edge.
BEGIN;
CREATE FUNCTION public.siat_reclamar_outbox_9a_v2(
  p_worker_id text, p_lock_segundos integer, p_habilitar_anulacion boolean, p_habilitar_reversion boolean
) RETURNS SETOF public.siat_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF coalesce(trim(p_worker_id),'')='' OR p_lock_segundos NOT BETWEEN 15 AND 600 THEN
    RAISE EXCEPTION 'Parámetros de worker inválidos.';
  END IF;
  SELECT id INTO v_id FROM public.siat_outbox
  WHERE estado IN ('PENDIENTE','REINTENTAR') AND disponible_desde<=now()
    AND (locked_until IS NULL OR locked_until<now())
    AND tipo_tarea NOT IN ('REGISTRAR_EVENTO','CONCILIAR_EVENTO','GENERAR_PAQUETES_EVENTO','ENVIAR_PAQUETE','VALIDAR_PAQUETE','CONCILIAR_FACTURA_PAQUETE')
    AND (tipo_tarea NOT IN ('ANULAR_FACTURA','CONCILIAR_ANULACION') OR (
      p_habilitar_anulacion IS TRUE
      AND factura_id NOT IN ('c2279bbb-e851-468b-afe6-8ebf0b436d28'::uuid,'08dd889e-f2f7-4acb-be2e-2f911aae9919'::uuid)
      AND EXISTS (SELECT 1 FROM public.siat_9a_notificaciones n WHERE n.factura_id=siat_outbox.factura_id AND n.operacion='ANULACION' AND n.estado='PENDIENTE')
      AND ((tipo_tarea='ANULAR_FACTURA' AND payload->>'confirmacionExpresa'='true' AND payload->>'declaracionNoUtilizadaDDJJ'='true')
        OR (tipo_tarea='CONCILIAR_ANULACION' AND EXISTS (SELECT 1 FROM public.siat_outbox previo WHERE previo.factura_id=siat_outbox.factura_id AND previo.tipo_tarea='ANULAR_FACTURA' AND previo.payload->>'confirmacionExpresa'='true' AND previo.payload->>'transmisionFiscalIniciadaAt' IS NOT NULL)))
    ))
    AND (tipo_tarea NOT IN ('REVERTIR_ANULACION','CONCILIAR_REVERSION') OR (
      p_habilitar_reversion IS TRUE
      AND factura_id NOT IN ('c2279bbb-e851-468b-afe6-8ebf0b436d28'::uuid,'08dd889e-f2f7-4acb-be2e-2f911aae9919'::uuid)
      AND EXISTS (SELECT 1 FROM public.siat_9a_notificaciones n WHERE n.factura_id=siat_outbox.factura_id AND n.operacion='REVERSION' AND n.estado='PENDIENTE')
      AND ((tipo_tarea='REVERTIR_ANULACION' AND payload->>'confirmacionExpresa'='true')
        OR (tipo_tarea='CONCILIAR_REVERSION' AND EXISTS (SELECT 1 FROM public.siat_outbox previo WHERE previo.factura_id=siat_outbox.factura_id AND previo.tipo_tarea='REVERTIR_ANULACION' AND previo.payload->>'confirmacionExpresa'='true' AND previo.payload->>'transmisionFiscalIniciadaAt' IS NOT NULL)))
    ))
  ORDER BY disponible_desde,created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY UPDATE public.siat_outbox SET estado='PROCESANDO',locked_by=p_worker_id,
    locked_until=now()+make_interval(secs=>p_lock_segundos),intentos=intentos+1 WHERE id=v_id RETURNING *;
END $$;
REVOKE ALL ON FUNCTION public.siat_reclamar_outbox_9a_v2(text,integer,boolean,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.siat_reclamar_outbox_9a_v2(text,integer,boolean,boolean) TO service_role;
COMMIT;
