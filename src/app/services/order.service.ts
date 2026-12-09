import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, defer, EMPTY, finalize, map, mergeMap, Observable, of, ReplaySubject, throwError, timeout } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { CartService } from './cart';
import { normalizeCheckoutRequest, readError, readQuote } from './checkout.service';
import { AcceptedQuote, CreateOrderRequest, CreateOrderResponse, ORDER_STATUSES, OrderErrorResponse, OrderDto, OrderFilters, OrderListResponse, OrderResponse, OrderStatus } from '../interfaces/order.interface';
import { CheckoutQuoteResponse } from '../interfaces/checkout.interface';
import { CartItem } from '../interfaces/cart-item.interface';
import { parseCouponDate } from '../validators/coupon.validators';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const invalid = (status = 400) => new HttpErrorResponse({ status, statusText: 'Contrato de pedido no válido' });
const stamp = '2000-01-01T00:00:00.000Z';

export function normalizeOrderFilters(value: unknown): Required<Pick<OrderFilters, 'page'>> & Pick<OrderFilters, 'status'> {
  if (!object(value) || Object.keys(value).some(k => !['status','page'].includes(k)) ||
      (Object.hasOwn(value, 'status') && !ORDER_STATUSES.includes(value['status'] as OrderStatus))) throw invalid();
  const page = Object.hasOwn(value, 'page') ? value['page'] : 1;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger((page - 1) * 20)) throw invalid();
  return Object.freeze({ page, ...(Object.hasOwn(value, 'status') ? { status: value['status'] as OrderStatus } : {}) });
}

export function readOrderDto(value: unknown): OrderDto {
  if (!object(value)) throw invalid(502);
  const o = value;
  if (!exact(o, ['id','currency','items','subtotal','discount','total','coupon','deliveryType','paymentMethod','status','createdAt', ...(o['deliveryType'] === 'DELIVERY' ? ['address'] : [])]) ||
      typeof o['id'] !== 'string' || !/^[a-f\d]{24}$/.test(o['id']) || !parseCouponDate(o['createdAt']) || !ORDER_STATUSES.includes(o['status'] as OrderStatus) ||
      !['PICKUP','DELIVERY'].includes(o['deliveryType'] as string) || o['paymentMethod'] !== 'CASH') throw invalid(502);
  if (o['deliveryType'] === 'DELIVERY' && (typeof o['address'] !== 'string' || !o['address'].trim() || o['address'] !== o['address'].trim() || [...o['address']].length > 500)) throw invalid(502);
  const coupon = o['coupon'];
  if (coupon !== null && (!object(coupon) || !exact(coupon, ['code','discountType','value']))) throw invalid(502);
  const selection = normalizeCheckoutRequest({ items: Array.isArray(o['items']) ? o['items'].map(i => object(i) ? { productId: i['productId'], quantity: i['quantity'] } : i) : o['items'],
    ...(object(coupon) ? { couponCode: coupon['code'] } : {}) });
  if (!selection) throw invalid(502);
  const q = readQuote({ ok: true, evaluatedAt: o['createdAt'], quote: { currency: o['currency'], items: o['items'], subtotal: o['subtotal'], discount: o['discount'], total: o['total'],
    coupon: coupon === null ? { status: 'NONE' } : { status: 'APPLIED', ...coupon } } }, selection).quote;
  return Object.freeze({ ...q, id: o['id'], coupon: q.coupon.status === 'APPLIED' ? Object.freeze({ code: q.coupon.code, discountType: q.coupon.discountType, value: q.coupon.value }) : null,
    deliveryType: o['deliveryType'] as OrderDto['deliveryType'], ...(o['deliveryType'] === 'DELIVERY' ? { address: o['address'] as string } : {}), paymentMethod: 'CASH', status: o['status'] as OrderStatus, createdAt: o['createdAt'] as string });
}

export function readOrderList(value: unknown, filters: OrderFilters): OrderListResponse {
  if (!object(value) || !exact(value, ['ok','orders','pagination']) || value['ok'] !== true || !Array.isArray(value['orders']) || value['orders'].length > 20 || !object(value['pagination'])) throw invalid(502);
  const p = value['pagination'], orders = value['orders'].map(readOrderDto);
  if (!exact(p, ['page','pageSize','hasNext']) || p['page'] !== (filters.page ?? 1) || p['pageSize'] !== 20 || typeof p['hasNext'] !== 'boolean' ||
      (p['hasNext'] && orders.length !== 20) || new Set(orders.map(o => o.id)).size !== orders.length) throw invalid(502);
  orders.forEach((order, index) => {
    const previous = orders[index - 1];
    if ((filters.status && order.status !== filters.status) || (previous && (previous.createdAt < order.createdAt || (previous.createdAt === order.createdAt && previous.id <= order.id)))) throw invalid(502);
  });
  return Object.freeze({ ok: true, orders: Object.freeze(orders), pagination: Object.freeze({ page: p['page'] as number, pageSize: 20, hasNext: p['hasNext'] }) });
}

export function normalizeOrderRequest(v: unknown): CreateOrderRequest | null {
  try {
    if (!object(v) || Object.keys(v).some(k => !['items','couponCode','deliveryType','address','paymentMethod','acceptedQuote','idempotencyKey'].includes(k))) return null;
    const selection = normalizeCheckoutRequest({ items: v['items'], ...(Object.hasOwn(v, 'couponCode') ? { couponCode: v['couponCode'] } : {}) });
    if (!selection || v['paymentMethod'] !== 'CASH' || !['PICKUP','DELIVERY'].includes(v['deliveryType'] as string) || typeof v['idempotencyKey'] !== 'string' ||
        !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(v['idempotencyKey'])) return null;
    const quote = readQuote({ ok: true, evaluatedAt: stamp, quote: v['acceptedQuote'] }, selection).quote;
    if (quote.coupon.status === 'REJECTED') return null;
    let address: string | undefined;
    if (v['deliveryType'] === 'DELIVERY') {
      if (typeof v['address'] !== 'string' || !(address = v['address'].trim()) || [...address].length > 500) return null;
    } else if (Object.hasOwn(v, 'address')) return null;
    return Object.freeze({ ...selection, deliveryType: v['deliveryType'] as 'PICKUP' | 'DELIVERY', ...(address === undefined ? {} : { address }),
      paymentMethod: 'CASH', acceptedQuote: quote as AcceptedQuote, idempotencyKey: v['idempotencyKey'].toLowerCase() });
  } catch { return null; }
}

export function readOrderResponse(v: unknown, intent: CreateOrderRequest): CreateOrderResponse {
  if (!object(v) || !exact(v, ['ok','msg','order']) || v['ok'] !== true || typeof v['msg'] !== 'string' || !v['msg'].trim() || !object(v['order'])) throw invalid(502);
  const order = readOrderDto(v['order']);
  if (order.deliveryType !== intent.deliveryType || order.address !== intent.address || order.paymentMethod !== intent.paymentMethod) throw invalid(502);
  const quote = readQuote({ ok: true, evaluatedAt: order.createdAt, quote: { currency: order.currency, items: order.items, subtotal: order.subtotal, discount: order.discount, total: order.total,
    coupon: order.coupon === null ? { status: 'NONE' } : { status: 'APPLIED', ...order.coupon } } }, intent).quote;
  if (JSON.stringify(quote) !== JSON.stringify(intent.acceptedQuote)) throw invalid(502);
  return Object.freeze({ ok: true, msg: v['msg'], order });
}

export interface OrderAttempt {
  readonly identity: string; readonly generation: number; readonly body: CreateOrderRequest; readonly cartRef: readonly CartItem[];
  readonly phase: 'pending' | 'uncertain' | 'rejected' | 'blocked' | 'confirmed'; readonly uncertain: boolean;
  readonly message: string; readonly response?: CreateOrderResponse; readonly httpStatus?: number;
  readonly error?: OrderErrorResponse; readonly freshQuote?: CheckoutQuoteResponse;
}

@Injectable({ providedIn: 'root' })

export class OrderService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly cart = inject(CartService);
  private readonly value = signal<OrderAttempt | null>(null);
  private owner: object | null = null;
  private current(a: OrderAttempt): boolean { return this.auth.isCurrent(a.generation) && this.auth.user()?.id === a.identity && this.auth.role() === 'CLIENT_ROLE'; }
  readonly attempt = computed(() => { const a = this.value(); return a && this.current(a) ? a : null; });
  readonly blocked = computed(() => { const a = this.attempt(); return !!a && a.phase !== 'rejected'; });
  constructor() {
    effect(() => { const a = this.value(); if (a && !this.current(a)) { this.owner = null; this.value.set(null); } });
  }
  
  getOrders(filters: OrderFilters = {}): Observable<OrderListResponse> {
    return defer(() => {
      const normalized = normalizeOrderFilters(filters);
      let params = new HttpParams().set('page', normalized.page);
      if (normalized.status) params = params.set('status', normalized.status);
      return this.read(environment.apiUrl + '/orders', params, value => readOrderList(value, normalized));
    });
  }
  
  getOrderById(id: string): Observable<OrderResponse> {
    return defer(() => {
      if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) return throwError(() => invalid());
      const normalized = id.toLowerCase();
      return this.read(environment.apiUrl + '/orders/' + normalized, new HttpParams(), value => {
        if (!object(value) || !exact(value, ['ok','order']) || value['ok'] !== true) throw invalid(502);
        const order = readOrderDto(value['order']); if (order.id !== normalized) throw invalid(502);
        return Object.freeze({ ok: true as const, order });
      });
    });
  }
  
  private read<T>(url: string, params: HttpParams, decode: (value: unknown) => T): Observable<T> {
    return defer(() => {
      const session = this.auth.authenticationSnapshot();
      if (!session || session.user.role !== 'CLIENT_ROLE') return throwError(() => invalid(session ? 403 : 401));
      const current = () => this.auth.isCurrent(session.generation) && this.auth.user()?.id === session.user.id && this.auth.role() === 'CLIENT_ROLE';
      return this.http.get<unknown>(url, { params }).pipe(mergeMap(value => current() ? of(value) : EMPTY), map(decode), catchError((error: unknown) => current() ? throwError(() => error) : EMPTY));
    });
  }
  
  createOrder(input: CreateOrderRequest, cartRef: readonly CartItem[]): Observable<CreateOrderResponse> {
    const result = new ReplaySubject<CreateOrderResponse>(1);
    const session = this.auth.authenticationSnapshot(), body = normalizeOrderRequest(input);
    if (!session || session.user.role !== 'CLIENT_ROLE' || !body || this.blocked() || cartRef !== this.cart.items() ||
        JSON.stringify(body.items) !== JSON.stringify(normalizeCheckoutRequest({ items: cartRef })?.items)) {
      result.error(invalid(!session ? 401 : 400)); return result.asObservable();
    }
    this.send({ identity: session.user.id, generation: session.generation, body, cartRef, phase: 'pending', uncertain: false, message: 'Registrando pedido…' }, result);
    return result.asObservable();
  }
  
  retryOrder(): Observable<CreateOrderResponse> {
    const result = new ReplaySubject<CreateOrderResponse>(1), a = this.attempt();
    if (!a || a.phase !== 'uncertain') { result.error(invalid()); return result.asObservable(); }
    this.send({ ...a, phase: 'pending', message: 'Comprobando el resultado del mismo pedido…' }, result); return result.asObservable();
  }
  
  dismissConfirmed(): void { if (this.attempt()?.phase === 'confirmed') this.value.set(null); }
  private send(a: OrderAttempt, result: ReplaySubject<CreateOrderResponse>): void {
    const owner = {}; this.owner = owner; this.value.set(a);
    // Esta suscripción pertenece al servicio raíz; destruir Checkout no cancela una escritura.
    this.http.post<unknown>(environment.apiUrl + '/orders', a.body, { observe: 'response' }).pipe(timeout({ first: 20000 }),
      finalize(() => { if (this.owner === owner) this.owner = null; })).subscribe({
      next: response => {
        if (!this.current(a) || this.owner !== owner) { result.complete(); return; }
        try {
          if (![200,201].includes(response.status)) throw invalid(502);
          const valid = readOrderResponse(response.body, a.body);
          this.value.set({ ...a, phase: 'confirmed', message: 'Pedido registrado.', response: valid, httpStatus: response.status });
          if (this.current(a) && this.cart.items() === a.cartRef) this.cart.clear();
          result.next(valid); result.complete();
        } catch { this.fail(a, invalid(502)); result.complete(); }
      },
      error: (error: unknown) => {
        if (this.current(a) && this.owner === owner) this.fail(a, error);
        result.complete();
      },
    });
  }
  
  private fail(a: OrderAttempt, failure: unknown): void {
    const error = failure instanceof HttpErrorResponse ? failure : invalid(0);
    if (error.status === 401) { this.auth.invalidateIfCurrent(a.generation); this.value.set(null); return; }
    let body: OrderErrorResponse | undefined, freshQuote: CheckoutQuoteResponse | undefined;
    try {
      if (error.status === 409) {
        const v: unknown = error.error;
        if (!object(v) || v['ok'] !== false || typeof v['msg'] !== 'string' || !v['msg'].trim()) throw invalid(502);
        if (['QUOTE_CHANGED','COUPON_REJECTED'].includes(v['code'] as string) && exact(v, ['ok','msg','code','quote','evaluatedAt'])) {
          freshQuote = readQuote({ ok: true, quote: v['quote'], evaluatedAt: v['evaluatedAt'] }, a.body);
          if (v['code'] === 'COUPON_REJECTED' ? freshQuote.quote.coupon.status !== 'REJECTED' : freshQuote.quote.coupon.status === 'REJECTED') throw invalid(502);
          body = { ok: false, msg: v['msg'], code: v['code'] as string, quote: freshQuote.quote, evaluatedAt: freshQuote.evaluatedAt };
        } else if (v['code'] === 'IDEMPOTENCY_CONFLICT' && exact(v, ['ok','msg','code'])) body = { ok: false, msg: v['msg'], code: 'IDEMPOTENCY_CONFLICT' };
        else body = readError(error, a.body).error as OrderErrorResponse;
      } else if (![400,403,413,415].includes(error.status)) throw invalid(502);
    } catch {
      this.value.set({ ...a, phase: 'uncertain', uncertain: true, message: 'No pudimos confirmar el resultado. El pedido podría haberse registrado. Comprueba la misma operación; no inicies otra compra.' }); return;
    }
    if (error.status === 403) {
      this.auth.getMe().pipe(timeout({ first: 10000 })).subscribe({
        next: result => {
          const latest = this.attempt();
          if (!a.uncertain && this.current(a) && result.user.role === 'CLIENT_ROLE' && latest?.body === a.body && latest.phase === 'blocked')
            this.value.set({ ...latest, phase: 'rejected', message: 'Permisos comprobados. Actualiza la cotización antes de confirmar nuevamente.' });
        },
        error: (e: unknown) => { if (e instanceof HttpErrorResponse && e.status === 401) this.auth.invalidateIfCurrent(a.generation); },
      });
    }
    this.value.set({ ...a, phase: a.uncertain ? 'uncertain' : body?.code === 'IDEMPOTENCY_CONFLICT' || error.status === 403 ? 'blocked' : 'rejected',
      uncertain: a.uncertain, message: a.uncertain ? 'El intento anterior sigue sin resolverse. Conservamos la misma clave; este rechazo no descarta una escritura anterior.' : body?.msg ?? 'La solicitud fue rechazada. Revisa los datos o permisos.',
      ...(body ? { error: body } : {}), ...(freshQuote ? { freshQuote } : {}) });
  }
}
