/** Normaliza teléfonos de clientes sin hacer obligatorio el campo. */
export function normalizeCustomerPhone(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? "";
  if (!value) return null;
  const phone = value.replace(/[\s()-]/g, "");
  if (/^[2-7]\d{7}$/.test(phone)) return `+591${phone}`;
  if (/^\+591[2-7]\d{7}$/.test(phone)) return phone;
  if (/^\+[1-9]\d{7,14}$/.test(phone) && !phone.startsWith("+591")) return phone;
  throw new Error("Ingresa un teléfono boliviano de 8 dígitos o un número internacional con + y código de país.");
}
