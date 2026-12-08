import { DiscountType, type CouponCalculation, type CouponData, type CouponStatus } from '../interfaces/coupon.interface.js';
import { centsToPrice, isValidPriceCents, priceToCents } from '../models/product.model.js';

const canonicalDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function normalizeCouponCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  // Validar ASCII ANTES de convertir: por ejemplo, ß no debe convertirse en SS.
  return /^[A-Za-z0-9]{3,30}$/.test(code) ? code.toUpperCase() : null;
}

export function isDiscountType(value: unknown): value is DiscountType {
  return value === DiscountType.PERCENTAGE || value === DiscountType.FIXED_AMOUNT;
}

export function isMoneyCents(value: unknown): value is number {
  return value === 0 || isValidPriceCents(value);
}

export function minimumAmountToCents(value: unknown): number | null {
  return value === 0 ? 0 : priceToCents(value);
}

export function moneyCentsToAmount(value: number): number {
  if (!isMoneyCents(value)) throw new Error('Importe monetario no representable.');
  return value === 0 ? 0 : centsToPrice(value);
}

export function isDiscountUnits(type: unknown, units: unknown): units is number {
  return isDiscountType(type) && isValidPriceCents(units) &&
    (type !== DiscountType.PERCENTAGE || units <= 10000);
}

export function discountValueToUnits(type: unknown, value: unknown): number | null {
  const units = priceToCents(value);
  return units !== null && isDiscountUnits(type, units) ? units : null;
}

export function discountUnitsToValue(type: unknown, units: number): number {
  if (!isDiscountUnits(type, units)) throw new Error('Valor de descuento no válido.');
  return centsToPrice(units);
}

export function isCanonicalDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime()) && canonicalDate.test(value.toISOString());
}

export function parseCanonicalDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !canonicalDate.test(value)) return null;
  const date = new Date(value);
  return isCanonicalDate(date) && date.toISOString() === value ? date : null;
}

export function validCouponPeriod(start: unknown, end: unknown): boolean {
  return isCanonicalDate(start) && isCanonicalDate(end) && start.getTime() < end.getTime();
}

export function isValidCoupon(coupon: CouponData): boolean {
  return typeof coupon.code === 'string' && normalizeCouponCode(coupon.code) === coupon.code && typeof coupon.description === 'string' &&
    coupon.description === coupon.description.trim() && coupon.description.length >= 1 && coupon.description.length <= 500 &&
    isDiscountUnits(coupon.discountType, coupon.valueUnits) && isMoneyCents(coupon.minimumAmountCents) &&
    validCouponPeriod(coupon.startDate, coupon.endDate) && typeof coupon.active === 'boolean';
}

export function couponStatus(coupon: Pick<CouponData, 'active' | 'startDate' | 'endDate'>, now: Date): CouponStatus {
  if (typeof coupon.active !== 'boolean' || !validCouponPeriod(coupon.startDate, coupon.endDate) || !isCanonicalDate(now)) {
    throw new Error('No se puede evaluar la vigencia del cupón.');
  }
  if (!coupon.active) return 'INACTIVE';
  if (now.getTime() < coupon.startDate.getTime()) return 'SCHEDULED';
  return now.getTime() >= coupon.endDate.getTime() ? 'EXPIRED' : 'CURRENT';
}

function safeMoney(value: bigint): number | null {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const cents = Number(value);
  return isMoneyCents(cents) ? cents : null;
}

// Función de dominio sin consultas ni reloj implícito. No autoriza pedidos vacíos
export function calculateCouponDiscount(subtotalCents: number, coupon: CouponData, now: Date): CouponCalculation {
  if (!isMoneyCents(subtotalCents)) return { applicable: false, reason: 'INVALID_SUBTOTAL' };
  if (!isValidCoupon(coupon) || !isCanonicalDate(now)) return { applicable: false, reason: 'INVALID_COUPON' };
  const status = couponStatus(coupon, now);
  if (status !== 'CURRENT') return { applicable: false, reason: status };
  if (subtotalCents < coupon.minimumAmountCents) return { applicable: false, reason: 'MINIMUM_AMOUNT' };
  const subtotal = BigInt(subtotalCents), units = BigInt(coupon.valueUnits);
  // División entera: centavo más cercano; en el empate de medio centavo, subir.
  const calculated = coupon.discountType === DiscountType.PERCENTAGE ? (subtotal * units + 5000n) / 10000n : units;
  const capped = calculated > subtotal ? subtotal : calculated;
  const discountCents = safeMoney(capped), totalCents = safeMoney(subtotal - capped);
  if (discountCents === null || totalCents === null) return { applicable: false, reason: 'UNREPRESENTABLE_RESULT' };
  return { applicable: true, discountCents, totalCents };
}
