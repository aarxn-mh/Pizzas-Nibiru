import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { catchError, defer, EMPTY, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { CheckoutErrorResponse, CheckoutIssue, CheckoutQuoteRequest, CheckoutQuoteResponse, QuoteCoupon } from '../interfaces/checkout.interface';
import { PRODUCT_IMAGE_OPTIONS } from '../interfaces/product.interface';
import { normalizeCouponCode, parseCouponDate, validCouponValue } from '../validators/coupon.validators';
import { productPriceToCents, safeMoneyCents } from '../validators/product.validators';
import { AuthService } from './auth.service';

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.hasOwn(v, k));
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f\d]{24}$/.test(v);
const bad = (status = 400) => new HttpErrorResponse({ status, statusText: status === 502 ? 'Respuesta de Checkout no válida' : 'Solicitud de Checkout no válida' });
const cents = (v: unknown) => v === 0 ? 0 : productPriceToCents(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.trim() === v;

// Compartida con la página para identificar exactamente la selección cotizada.
export function normalizeCheckoutRequest(v: unknown): CheckoutQuoteRequest | null {
  if (!object(v) || Object.keys(v).some(k => !['items', 'couponCode'].includes(k)) || !Object.hasOwn(v, 'items') ||
      !Array.isArray(v['items']) || v['items'].length < 1 || v['items'].length > 100) return null;
  const seen = new Set<string>(); let count = 0n;
  const items: { productId: string; quantity: number }[] = [];
  for (const item of v['items']) {
    if (!object(item) || !keys(item, ['productId', 'quantity']) || typeof item['productId'] !== 'string' ||
        !/^[a-f\d]{24}$/i.test(item['productId']) || typeof item['quantity'] !== 'number' || !Number.isSafeInteger(item['quantity']) || item['quantity'] < 1) return null;
    const productId = item['productId'].toLowerCase();
    if (seen.has(productId)) return null;
    seen.add(productId); count += BigInt(item['quantity']);
    if (count > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    items.push(Object.freeze({ productId, quantity: item['quantity'] }));
  }
  const selection = Object.freeze(items);
  if (!Object.hasOwn(v, 'couponCode')) return Object.freeze({ items: selection });
  const couponCode = normalizeCouponCode(v['couponCode']);
  return couponCode === null ? null : Object.freeze({ items: selection, couponCode });
}

function readCoupon(v: unknown, request: CheckoutQuoteRequest): QuoteCoupon {
  if (!object(v)) throw bad(502);
  if (v['status'] === 'NONE' && keys(v, ['status']) && request.couponCode === undefined) return Object.freeze({ status: 'NONE' });
  if (!request.couponCode || v['code'] !== request.couponCode) throw bad(502);
  if (v['status'] === 'APPLIED' && keys(v, ['status', 'code', 'discountType', 'value']) && validCouponValue(v['discountType'], v['value'])) {
    return Object.freeze({ status: 'APPLIED', code: request.couponCode, discountType: v['discountType'] as 'PERCENTAGE' | 'FIXED_AMOUNT', value: v['value'] });
  }
  if (v['status'] === 'REJECTED' && keys(v, ['status', 'code', 'reason', 'msg']) && text(v['msg']) &&
      (v['reason'] === 'NOT_APPLICABLE' || v['reason'] === 'MINIMUM_AMOUNT')) {
    return Object.freeze({ status: 'REJECTED', code: request.couponCode, reason: v['reason'], msg: v['msg'] });
  }
  throw bad(502);
}

export function readQuote(v: unknown, request: CheckoutQuoteRequest): CheckoutQuoteResponse {
  if (!object(v) || !keys(v, ['ok', 'evaluatedAt', 'quote']) || v['ok'] !== true || !parseCouponDate(v['evaluatedAt']) || !object(v['quote'])) throw bad(502);
  const q = v['quote'];
  if (!keys(q, ['currency', 'items', 'subtotal', 'discount', 'total', 'coupon']) || q['currency'] !== 'MXN' ||
      !Array.isArray(q['items']) || q['items'].length !== request.items.length) throw bad(502);
  let sum = 0n;
  const items = q['items'].map((line: unknown, index: number) => {
    const expected = request.items[index]!;
    if (!object(line) || !keys(line, ['productId', 'name', 'image', 'quantity', 'unitPrice', 'lineSubtotal']) ||
        !id(line['productId']) || line['productId'] !== expected.productId || line['quantity'] !== expected.quantity || !text(line['name']) ||
        !PRODUCT_IMAGE_OPTIONS.some(option => option.value === line['image'])) throw bad(502);
    const unit = productPriceToCents(line['unitPrice']), amount = productPriceToCents(line['lineSubtotal']);
    if (unit === null || amount === null || safeMoneyCents(BigInt(unit) * BigInt(expected.quantity)) !== amount) throw bad(502);
    sum += BigInt(amount);
    return Object.freeze({ productId: expected.productId, quantity: expected.quantity, name: line['name'], image: line['image'] as string,
      unitPrice: line['unitPrice'] as number, lineSubtotal: line['lineSubtotal'] as number });
  });
  const subtotal = productPriceToCents(q['subtotal']), discount = cents(q['discount']), total = cents(q['total']);
  if (subtotal === null || discount === null || total === null || safeMoneyCents(sum) !== subtotal || discount > subtotal ||
      BigInt(subtotal) - BigInt(discount) !== BigInt(total)) throw bad(502);
  const coupon = readCoupon(q['coupon'], request);
  if (coupon.status !== 'APPLIED' && (discount !== 0 || total !== subtotal)) throw bad(502);
  // Solo comprobar integridad aritmética. El algoritmo del descuento pertenece a Express.
  return Object.freeze({ ok: true, evaluatedAt: v['evaluatedAt'] as string, quote: Object.freeze({ currency: 'MXN', items: Object.freeze(items),
    subtotal: q['subtotal'] as number, discount: q['discount'] as number, total: q['total'] as number, coupon }) });
}

export function readError(error: HttpErrorResponse, request: CheckoutQuoteRequest): HttpErrorResponse {
  if (error.status !== 409) return error;
  
  const v: unknown = error.error;
  if (!object(v) || v['ok'] !== false || !text(v['msg'])) throw bad(502);
  
  let body: CheckoutErrorResponse;
  if (v['code'] === 'AMOUNT_OUT_OF_RANGE' && keys(v, ['ok', 'msg', 'code'])) {
    body = { ok: false, msg: v['msg'], code: 'AMOUNT_OUT_OF_RANGE' };
  } else if (v['code'] === 'CART_UNAVAILABLE' && keys(v, ['ok', 'msg', 'code', 'issues']) && Array.isArray(v['issues']) && v['issues'].length) {
    let previous = -1;
    const issues: CheckoutIssue[] = v['issues'].map((entry: unknown) => {
      if (!object(entry) || !keys(entry, ['productId', 'code', 'msg']) || !id(entry['productId']) || entry['code'] !== 'UNAVAILABLE' || !text(entry['msg'])) throw bad(502);
      const index = request.items.findIndex(item => item.productId === entry['productId']);
      if (index <= previous) throw bad(502);
      previous = index;
      return Object.freeze({ productId: entry['productId'], code: 'UNAVAILABLE', msg: entry['msg'] });
    });
    body = { ok: false, msg: v['msg'], code: 'CART_UNAVAILABLE', issues: Object.freeze(issues) };
  } else throw bad(502);
  return new HttpErrorResponse({ status: error.status, statusText: error.statusText, headers: error.headers,
    url: error.url ?? undefined, error: Object.freeze(body) });
}

@Injectable({
  providedIn: 'root',
})
export class CheckoutService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly url = environment.apiUrl + '/checkout/quote';

  quoteCheckout(input: CheckoutQuoteRequest): Observable<CheckoutQuoteResponse> {
    return defer(() => {
      const session = this.auth.authenticationSnapshot();
      if (!session) return throwError(() => bad(401));
      if (session.user.role !== 'CLIENT_ROLE') return throwError(() => bad(403));
      const body = normalizeCheckoutRequest(input);
      if (!body) return throwError(() => bad());
      const current = () => this.auth.isCurrent(session.generation) && this.auth.user()?.id === session.user.id && this.auth.role() === 'CLIENT_ROLE';
      return this.http.post<unknown>(this.url, body).pipe(
        mergeMap(value => current() ? of(value) : EMPTY),
        map(value => readQuote(value, body)),
        catchError((error: unknown) => {
          if (!current()) return EMPTY;
          return throwError(() => error instanceof HttpErrorResponse ? readError(error, body) : bad(502));
        }),
      );
    });
  }
}
