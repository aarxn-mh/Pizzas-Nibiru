import { ValidatorFn } from '@angular/forms';

// Contrato monetario del API: representación decimal canónica, sin redondear.
function decimalCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  
  const [mantissa, exponent = '0'] = value.toString().toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const digits = BigInt(whole! + fraction);
  const shift = Number(exponent) - fraction.length + 2;
  const factor = 10n ** BigInt(Math.abs(shift));
  
  if (shift < 0 && digits % factor !== 0n) return null;
  
  const cents = shift >= 0 ? digits * factor : digits / factor;
  return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function validProductPrice(value: unknown): value is number {
  const cents = decimalCents(value);
  return cents !== null && decimalCents(cents / 100) === cents;
}

// El control conserva texto: convertirlo primero a Number podría perder decimales.
export function parseProductPrice(text: unknown): number | null {
  if (typeof text !== 'string' || !/^\d+(?:\.\d+)?$/.test(text.trim())) return null;
  
  const [whole, fraction = ''] = text.trim().split('.');
  const effectiveFraction = fraction.replace(/0+$/, '');
  if (effectiveFraction.length > 2) return null;
  
  const cents = BigInt(whole!) * 100n + BigInt(effectiveFraction.padEnd(2, '0'));
  if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  
  const price = Number(text.trim());
  return validProductPrice(price) && decimalCents(price) === Number(cents) ? price : null;
}

export const productPrice: ValidatorFn = control => parseProductPrice(control.value) === null ? { price: true } : null;

// Ningún centavo se redondea: validar también la representación final en MXN.
export function productPriceToCents(value: unknown): number | null {
  return validProductPrice(value) ? decimalCents(value) : null;
}

export function safeMoneyCents(value: bigint): number | null {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const cents = Number(value);
  return cents === 0 || productPriceToCents(cents / 100) === cents ? cents : null;
}

export function selectionCents(price: number, quantity: number): number | null {
  const cents = productPriceToCents(price);
  return cents !== null && Number.isSafeInteger(quantity) && quantity > 0
    ? safeMoneyCents(BigInt(cents) * BigInt(quantity)) : null;
}
