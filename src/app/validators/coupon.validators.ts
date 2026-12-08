import { ValidatorFn } from '@angular/forms';
import { CouponDto, CouponStatus, DiscountType } from '../interfaces/coupon.interface';
import { parseProductPrice, validProductPrice } from './product.validators';

export const RESTAURANT_TIME_ZONE = 'America/Mexico_City';
export const COUPON_STATUSES: readonly CouponStatus[] = ['INACTIVE', 'SCHEDULED', 'EXPIRED', 'CURRENT'];
export const couponStatusLabel: Record<CouponStatus, string> = {
  INACTIVE: 'Inactivo', SCHEDULED: 'Programado', EXPIRED: 'Vencido', CURRENT: 'Vigente',
};
export const isDiscountType = (value: unknown): value is DiscountType => value === 'PERCENTAGE' || value === 'FIXED_AMOUNT';
export const isCouponStatus = (value: unknown): value is CouponStatus => COUPON_STATUSES.includes(value as CouponStatus);

export function normalizeCouponCode(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]{3,30}$/.test(value.trim())) return null;
  return value.trim().toUpperCase();
}
export const validCouponDescription = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 500;
export function validCouponValue(type: unknown, value: unknown): value is number {
  return isDiscountType(type) && validProductPrice(value) && (type !== 'PERCENTAGE' || value <= 100);
}
export const validMinimumAmount = (value: unknown): value is number => value === 0 || validProductPrice(value);

export function parseCouponValue(type: unknown, text: unknown): number | null {
  const value = parseProductPrice(text);
  return value !== null && validCouponValue(type, value) ? value : null;
}
export function parseMinimumAmount(text: unknown): number | null {
  if (typeof text !== 'string') return null;
  // Admitir cero textual sin convertir previamente y perder precisión decimal.
  if (/^0+(?:\.0+)?$/.test(text.trim())) return 0;
  return parseProductPrice(text);
}

export function parseCouponDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? date : null;
}
export function validCouponPeriod(start: unknown, end: unknown): boolean {
  const a = parseCouponDate(start), b = parseCouponDate(end);
  return !!a && !!b && a.getTime() < b.getTime();
}
export function checkedCouponStatus(coupon: Pick<CouponDto, 'active' | 'startDate' | 'endDate'>, evaluatedAt: string): CouponStatus | null {
  const now = parseCouponDate(evaluatedAt);
  if (!now || !validCouponPeriod(coupon.startDate, coupon.endDate) || typeof coupon.active !== 'boolean') return null;
  if (!coupon.active) return 'INACTIVE';
  if (now.getTime() < parseCouponDate(coupon.startDate)!.getTime()) return 'SCHEDULED';
  return now.getTime() >= parseCouponDate(coupon.endDate)!.getTime() ? 'EXPIRED' : 'CURRENT';
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let result = formatters.get(zone);
  if (!result) {
    result = new Intl.DateTimeFormat('en-US-u-ca-iso8601-nu-latn', { timeZone: zone, era: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formatters.set(zone, result);
  }
  return result;
}

function wallTime(date: Date, zone: string): string | null {
  const parts = Object.fromEntries(formatter(zone).formatToParts(date).map(part => [part.type, part.value]));
  const year = parts['era'] === 'BC' ? 1 - Number(parts['year']) : Number(parts['year']);
  if (year < 0 || year > 9999) return null;
  return `${String(year).padStart(4, '0')}-${parts['month']}-${parts['day']}T${parts['hour']}:${parts['minute']}:${parts['second']}`;
}

export function couponDateToLocal(value: string, zone = RESTAURANT_TIME_ZONE): string | null {
  const date = parseCouponDate(value);
  if (!date) return null;
  try { return wallTime(date, zone)?.slice(0, 16) ?? null; } catch { return null; }
}

export function localCouponDateToUtc(value: unknown, zone = RESTAURANT_TIME_ZONE): string | null {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (!match) return null;
  const local = `${match[1]}:${match[2] ?? '00'}.${(match[3] ?? '').padEnd(3, '0')}`;
  const nominal = parseCouponDate(local + 'Z');
  if (!nominal) return null;
  try {
    const offsets = new Set<number>(), candidates = new Set<string>();
    for (let hour = -48; hour <= 48; hour++) {
      const sample = new Date(nominal.getTime() + hour * 3600000), wall = wallTime(sample, zone);
      const represented = wall ? parseCouponDate(wall + '.000Z') : null;
      if (represented) offsets.add(represented.getTime() - Math.floor(sample.getTime() / 1000) * 1000);
    }
    for (const offset of offsets) {
      const date = new Date(nominal.getTime() - offset), wall = wallTime(date, zone);
      const candidate = date.toISOString();
      if (parseCouponDate(candidate) && wall + '.' + String(date.getUTCMilliseconds()).padStart(3, '0') === local) candidates.add(candidate);
    }
    return candidates.size === 1 ? [...candidates][0]! : null;
  } catch { return null; }
}

// Un control sin cambios conserva el instante confirmado, no solo sus minutos.
export function resolveCouponDate(local: string, original?: string): string | null {
  return original && parseCouponDate(original) && couponDateToLocal(original) === local ? original : localCouponDateToUtc(local);
}
export function formatCouponDate(value: string): string {
  const date = parseCouponDate(value);
  return date ? new Intl.DateTimeFormat('es-MX', { timeZone: RESTAURANT_TIME_ZONE, dateStyle: 'medium', timeStyle: 'long' }).format(date) : 'Fecha no válida';
}

export const couponCode: ValidatorFn = control => normalizeCouponCode(control.value) ? null : { couponCode: true };
export const couponDescription: ValidatorFn = control => validCouponDescription(control.value) ? null : { description: true };
export const couponMinimum: ValidatorFn = control => parseMinimumAmount(control.value) !== null ? null : { minimumAmount: true };
export function couponForm(original: () => CouponDto | null): ValidatorFn {
  return group => {
    const value = group.getRawValue(), baseline = original();
    const start = resolveCouponDate(value.startDate, baseline?.startDate), end = resolveCouponDate(value.endDate, baseline?.endDate);
    const errors = {
      ...(!isDiscountType(value.discountType) ? { discountType: true } : {}),
      ...(parseCouponValue(value.discountType, value.value) === null ? { value: true } : {}),
      ...(!start ? { startDate: true } : {}), ...(!end ? { endDate: true } : {}),
      ...(start && end && !validCouponPeriod(start, end) ? { period: true } : {}),
      ...(typeof value.active !== 'boolean' ? { active: true } : {}),
    } satisfies Record<string, boolean>;
    return Object.keys(errors).length ? errors : null;
  };
}
