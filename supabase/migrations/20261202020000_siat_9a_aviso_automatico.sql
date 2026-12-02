-- Reserva independiente de la operación fiscal. Solo servicio Edge, sin reintento automático.
BEGIN;
CREATE UNIQUE INDEX siat_9a_notificaciones_intento_unico ON public.siat_9a_notificaciones(intento_id) WHERE intento_id IS NOT NULL;
CREATE FUNCTION public.siat_9a_reservar_aviso_automatico(
  p_factura uuid, p_actor uuid, p_canal text, p_destino_hmac text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE f public.facturas_siat%ROWTYPE; n public.siat_9a_notificaciones%ROWTYPE; c public.siat_checkout_ventas%ROWTYPE; intento uuid:=gen_random_uuid();
BEGIN
  IF p_factura IN ('c2279bbb-e851-468b-afe6-8ebf0b436d28'::uuid,'08dd889e-f2f7-4acb-be2e-2f911aae9919'::uuid)
    OR p_canal NOT IN ('CORREO','WHATSAPP') OR p_destino_hmac !~ '^[A-F0-9]{64}$'
    OR NOT EXISTS (SELECT 1 FROM public.usuarios WHERE auth_user_id=p_actor AND activo AND rol='administrador') THEN
    RAISE EXCEPTION 'Aviso automático no autorizado.';
  END IF;
  SELECT * INTO f FROM public.facturas_siat WHERE id=p_factura FOR UPDATE;
  IF NOT FOUND OR f.ambiente <> 'PRUEBAS' OR f.estado_fiscal <> 'ANULADA' OR f.origen_fiscal <> 'VENTA'
    OR NOT public.siat_documento_checkout_9a(p_factura)
    OR NOT EXISTS (SELECT 1 FROM public.siat_configuracion WHERE id=true AND ambiente='PRUEBAS') THEN
    RAISE EXCEPTION 'Anulación fiscal de checkout no confirmada.';
  END IF;
  SELECT * INTO c FROM public.siat_checkout_ventas WHERE factura_id=p_factura;
  IF NOT FOUND OR c.venta_id IS DISTINCT FROM f.venta_id OR c.consentimiento IS DISTINCT FROM true
    OR c.canal IS DISTINCT FROM p_canal OR nullif(trim(c.destinatario),'') IS NULL THEN
    RAISE EXCEPTION 'Canal o consentimiento del comprador no disponible.';
  END IF;
  SELECT * INTO n FROM public.siat_9a_notificaciones WHERE factura_id=p_factura AND operacion='ANULACION' FOR UPDATE;
  IF NOT FOUND OR n.canal IS DISTINCT FROM p_canal OR n.destinatario_hmac IS DISTINCT FROM p_destino_hmac
    OR n.estado <> 'PENDIENTE' OR n.envio_intentado_at IS NOT NULL THEN
    RAISE EXCEPTION 'Aviso ya intentado o destinatario no coincide.';
  END IF;
  UPDATE public.siat_9a_notificaciones SET intento_id=intento,intento_por=p_actor,envio_intentado_at=now() WHERE id=n.id;
  INSERT INTO public.siat_auditoria(actor_auth_user_id,entidad,entidad_id,accion,contexto)
    VALUES(p_actor,'facturas_siat',p_factura::text,'AVISO_AUTOMATICO_RESERVADO',jsonb_build_object('canal',p_canal,'destinatario',n.destinatario_mascara));
  RETURN intento;
END $$;
REVOKE ALL ON FUNCTION public.siat_9a_reservar_aviso_automatico(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.siat_9a_reservar_aviso_automatico(uuid,uuid,text,text) TO service_role;

CREATE FUNCTION public.siat_9a_confirmar_aviso_automatico(p_intento uuid,p_actor uuid,p_evidencia_hash text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE n public.siat_9a_notificaciones%ROWTYPE;
BEGIN
  IF p_evidencia_hash !~ '^[A-F0-9]{64}$' OR NOT EXISTS (SELECT 1 FROM public.usuarios WHERE auth_user_id=p_actor AND activo AND rol='administrador') THEN
    RAISE EXCEPTION 'Administrador o evidencia inválidos.';
  END IF;
  SELECT * INTO n FROM public.siat_9a_notificaciones WHERE intento_id=p_intento FOR UPDATE;
  IF NOT FOUND OR n.intento_por IS DISTINCT FROM p_actor OR n.estado <> 'PENDIENTE'
    OR n.envio_intentado_at IS NULL OR n.canal NOT IN ('CORREO','WHATSAPP') THEN
    RAISE EXCEPTION 'Intento no disponible para confirmación.';
  END IF;
  UPDATE public.siat_9a_notificaciones SET estado='ENVIADA',evidencia_tipo='PROVEEDOR_ACEPTO',
    evidencia_hash=p_evidencia_hash,enviado_at=now(),enviado_por=p_actor WHERE id=n.id;
  INSERT INTO public.siat_auditoria(actor_auth_user_id,entidad,entidad_id,accion,estado_nuevo,contexto)
    VALUES(p_actor,'facturas_siat',n.factura_id::text,'AVISO_ACEPTADO_PROVEEDOR',jsonb_build_object('estado','ENVIADA'),
      jsonb_build_object('canal',n.canal,'evidenciaHash',p_evidencia_hash,'entregaConfirmada',false));
  RETURN 'ENVIADA';
END $$;
REVOKE ALL ON FUNCTION public.siat_9a_confirmar_aviso_automatico(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.siat_9a_confirmar_aviso_automatico(uuid,uuid,text) TO service_role;
COMMIT;
