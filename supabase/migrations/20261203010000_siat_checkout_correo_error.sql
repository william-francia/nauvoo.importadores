-- Conserva sólo el código no sensible devuelto por el proveedor de correo.
ALTER TABLE public.siat_checkout_ventas
  ADD COLUMN IF NOT EXISTS entrega_error_codigo text;
