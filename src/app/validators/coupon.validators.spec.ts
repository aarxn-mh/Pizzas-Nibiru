import { FormControl, FormGroup } from '@angular/forms';
import { vi } from 'vitest';
import { CouponDto } from '../interfaces/coupon.interface';
import { normalizeCouponCode, parseCouponValue, parseMinimumAmount, validCouponValue, validMinimumAmount,
  parseCouponDate, validCouponPeriod, checkedCouponStatus, couponDateToLocal, localCouponDateToUtc,
  resolveCouponDate, couponForm, couponCode, couponDescription, couponMinimum } from './coupon.validators';

describe('Validadores de cupones compatibles con Express', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('normaliza ASCII antes de mayúsculas', () => {
    expect(normalizeCouponCode(' nibiru10 ')).toBe('NIBIRU10');
    for (const code of ['ß123', 'ı123', 'ＮＩＢＩＲＵ', 'NI BIRU', 'NI-BIRU', 'ab', 'A'.repeat(31), '', 123, null]) expect(normalizeCouponCode(code)).toBeNull();
  });
  for (const type of ['PERCENTAGE', 'FIXED_AMOUNT']) {
    it('acepta importes exactos y rechaza inválidos para ' + type, () => {
      for (const value of [0.01, 0.29, 10, 12.5, 100]) expect(validCouponValue(type, value)).toBe(true);
      for (const value of [0, -1, '10', null, NaN, Infinity, 0.001, 1.001, Number.MAX_SAFE_INTEGER]) expect(validCouponValue(type, value)).toBe(false);
      for (const text of ['0.01', '0.29', '10.00', '12.500']) expect(parseCouponValue(type, text)).not.toBeNull();
      for (const text of ['0', '-1', '1.001', '1.00000000000000001', '90071992547409.92', '1e2', '', '1,50']) expect(parseCouponValue(type, text)).toBeNull();
    });
  }
  it('distingue porcentaje, fijo y mínimo cero sin máximo comercial', () => {
    expect(validCouponValue('PERCENTAGE', 100.01)).toBe(false);
    expect(validCouponValue('FIXED_AMOUNT', 100.01)).toBe(true);
    expect(validCouponValue('OTHER', 10)).toBe(false);
    expect(validMinimumAmount(0)).toBe(true); expect(validMinimumAmount('0')).toBe(false);
    expect(parseMinimumAmount(' 00.000 ')).toBe(0); expect(parseMinimumAmount('0.00001')).toBeNull();
    expect(parseMinimumAmount('200')).toBe(200); expect(parseCouponValue('FIXED_AMOUNT', '1000000.01')).toBe(1000000.01);
  });
  it('aplica validadores de controles y descripción de 500 caracteres', () => {
    expect(couponCode(new FormControl(' nibiru10 '))).toBeNull();
    expect(couponCode(new FormControl('ß123'))).not.toBeNull();
    expect(couponDescription(new FormControl('x'.repeat(500)))).toBeNull();
    expect(couponDescription(new FormControl('x'.repeat(501)))).not.toBeNull();
    expect(couponDescription(new FormControl(' '))).not.toBeNull();
    expect(couponMinimum(new FormControl('0'))).toBeNull();
  });
  for (const text of ['2027-02-30T00:00:00.000Z', '2027-02-29T00:00:00.000Z', '2027-01-01',
    '2027-01-01T00:00:00Z', '2027-01-01T00:00:00.000+00:00', '2027-01-01T24:00:00.000Z']) {
    it('rechaza fecha no canónica ' + text, () => expect(parseCouponDate(text)).toBeNull());
  }
  it('comprueba bisiestos y rango estricto', () => {
    expect(parseCouponDate('2028-02-29T00:00:00.000Z')).not.toBeNull();
    expect(validCouponPeriod('2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')).toBe(false);
  });
  for (const [at, status] of [['2027-01-14T23:59:59.999Z', 'SCHEDULED'], ['2027-01-15T00:00:00.000Z', 'CURRENT'],
    ['2027-01-15T23:59:59.999Z', 'CURRENT'], ['2027-01-16T00:00:00.000Z', 'EXPIRED']]) {
    it('inicio incluido y fin exclusivo en ' + at, () => {
      const coupon = { startDate: '2027-01-15T00:00:00.000Z', endDate: '2027-01-16T00:00:00.000Z', active: true };
      expect(checkedCouponStatus(coupon, at!)).toBe(status);
      expect(checkedCouponStatus({ ...coupon, active: false }, at!)).toBe('INACTIVE');
      expect(checkedCouponStatus(coupon, 'bad')).toBeNull();
    });
  }
  for (const zone of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    it('convierte explícitamente sin depender de TZ=' + zone, () => {
      vi.stubEnv('TZ', zone);
      expect(localCouponDateToUtc('2027-01-15T12:30')).toBe('2027-01-15T18:30:00.000Z');
      expect(couponDateToLocal('2027-01-15T18:30:00.000Z')).toBe('2027-01-15T12:30');
      expect(localCouponDateToUtc('2021-07-01T12:30')).toBe('2021-07-01T17:30:00.000Z');
      expect(localCouponDateToUtc('2027-01-15T12:30:45.123')).toBe('2027-01-15T18:30:45.123Z');
    });
  }
  for (const [text, zone] of [['2021-04-04T02:30', 'America/Mexico_City'], ['2021-10-31T01:30', 'America/Mexico_City'],
    ['2027-03-14T02:30', 'America/New_York'], ['2027-11-07T01:30', 'America/New_York']]) {
    it('rechaza hora inexistente o ambigua ' + text + ' ' + zone, () => expect(localCouponDateToUtc(text, zone)).toBeNull());
  }
  it('rechaza fechas locales imposibles, zona inexistente y conserva precisión original', () => {
    expect(localCouponDateToUtc('2027-02-30T12:30')).toBeNull();
    expect(localCouponDateToUtc('2027-01-15T12:30', 'Invalid/Zone')).toBeNull();
    const original = '2027-01-15T18:30:45.123Z';
    expect(resolveCouponDate('2027-01-15T12:30', original)).toBe(original);
    expect(resolveCouponDate('2027-01-15T12:31', original)).toBe('2027-01-15T18:31:00.000Z');
  });
  it('el formulario conserva periodos con segundos dentro del mismo minuto', () => {
    const original = { startDate: '2027-01-15T18:30:01.123Z', endDate: '2027-01-15T18:30:02.456Z' } as CouponDto;
    const group = new FormGroup({
      discountType: new FormControl('PERCENTAGE'), value: new FormControl('10'), active: new FormControl(true),
      startDate: new FormControl('2027-01-15T12:30'), endDate: new FormControl('2027-01-15T12:30'),
    }, { validators: couponForm(() => original) });
    expect(group.valid).toBe(true);
    group.controls.value.setValue('100.01'); expect(group.hasError('value')).toBe(true);
    group.controls.discountType.setValue('FIXED_AMOUNT'); expect(group.valid).toBe(true);
    group.controls.endDate.setValue('2027-01-14T12:30'); expect(group.hasError('period')).toBe(true);
  });
});
