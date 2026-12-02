-- Normaliza únicamente teléfonos nuevos o editados; no reescribe clientes históricos.
CREATE FUNCTION public.normalizar_telefono_cliente()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  telefono_limpio text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.telefono IS NOT DISTINCT FROM OLD.telefono THEN
    RETURN NEW;
  END IF;

  telefono_limpio := regexp_replace(btrim(coalesce(NEW.telefono, '')), '[[:space:]()-]', '', 'g');
  IF telefono_limpio = '' THEN
    NEW.telefono := NULL;
  ELSIF telefono_limpio ~ '^[2-7][0-9]{7}$' THEN
    NEW.telefono := '+591' || telefono_limpio;
  ELSIF telefono_limpio ~ '^\+591[2-7][0-9]{7}$'
     OR (telefono_limpio ~ '^\+[1-9][0-9]{7,14}$' AND telefono_limpio !~ '^\+591') THEN
    NEW.telefono := telefono_limpio;
  ELSE
    RAISE EXCEPTION 'Ingresa un teléfono boliviano de 8 dígitos o un número internacional con código de país.'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER clientes_telefono_bolivia_normalizar
BEFORE INSERT OR UPDATE OF telefono ON public.clientes
FOR EACH ROW EXECUTE FUNCTION public.normalizar_telefono_cliente();
