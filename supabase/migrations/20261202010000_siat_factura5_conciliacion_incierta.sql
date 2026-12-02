-- Corrige solo la clasificación interna de la factura 5. Conserva la respuesta
-- oficial 902/924, XML, CUF, numeración, venta, pago e inventario intactos.
-- El trigger existente registra el cambio de estado en siat_auditoria.
DO $$
BEGIN
  -- En instalaciones nuevas esta factura no existe: no hay datos que corregir.
  IF NOT EXISTS (SELECT 1 FROM public.facturas_siat WHERE id = '8ffb955c-5ffc-4c14-81cd-9687647e491d'::uuid) THEN
    RETURN;
  END IF;
  UPDATE public.facturas_siat AS f
     SET estado_fiscal = 'SIN_RESPUESTA',
         ultimo_error_sanitizado = 'Recepción sin respuesta; verificación 902/924: el SIN no encontró la factura. Revisión administrativa requerida; no reenviar automáticamente.'
   WHERE f.id = '8ffb955c-5ffc-4c14-81cd-9687647e491d'::uuid
     AND f.numero_factura = 5
     AND f.ambiente = 'PRUEBAS'
     AND f.origen_fiscal = 'VENTA'
     AND f.venta_id = 'dfa79e5a-cdd3-4835-8d54-b31d09cf4385'::uuid
     AND f.estado_fiscal = 'RECHAZADA'
     AND f.codigo_estado = 902
     AND f.transaccion = false
     AND f.codigo_recepcion IS NULL
     AND f.mensajes_siat::jsonb @> '[{"codigo":924}]'::jsonb
     AND EXISTS (
       SELECT 1 FROM public.siat_intentos_envio AS i
        WHERE i.factura_id = f.id
          AND i.operacion = 'RECEPCION_FACTURA'
          AND i.estado = 'AMBIGUO'
          AND i.codigo_http IS NULL
          AND i.codigo_siat IS NULL
     );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FACTURA5_CONCILIACION_PRECONDICIONES_NO_COINCIDEN';
  END IF;
END $$;
