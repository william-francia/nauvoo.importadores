-- Programador de CUFD para PRUEBAS. El token se genera en Vault y nunca se escribe en el job.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='siat_maintenance_token') THEN
   PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'), 'siat_maintenance_token');
 END IF;
END $$;

CREATE FUNCTION public.siat_validar_scheduler(p_token text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT length(coalesce(p_token,''))=64 AND EXISTS
 (SELECT 1 FROM vault.decrypted_secrets WHERE name='siat_maintenance_token' AND decrypted_secret=p_token)
$$;
REVOKE ALL ON FUNCTION public.siat_validar_scheduler(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.siat_validar_scheduler(text) TO service_role;

SELECT cron.schedule('siat-cufd-piloto', '0 * * * *', $$
 SELECT net.http_post(
   url := 'https://vzpufrxjmdjjkikvpeev.supabase.co/functions/v1/siat-maintenance',
   headers := jsonb_build_object('Content-Type','application/json','x-scheduler-secret',
     (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='siat_maintenance_token')),
   body := '{}'::jsonb,
   timeout_milliseconds := 30000
 );
$$);
