import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CheckoutService, normalizeCheckoutRequest } from './checkout.service';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';
import { CheckoutQuoteRequest, CheckoutQuoteResponse } from '../interfaces/checkout.interface';

const api = environment.apiUrl, url = api + '/checkout/quote', id = 'abcdefabcdefabcdefabcd01';
const user = { id, firstName: 'Ana', lastName: 'Prueba', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' };
const body = (couponCode?: string): CheckoutQuoteRequest => ({ items: [{ productId: id, quantity: 2 }], ...(couponCode ? { couponCode } : {}) });
const response = (coupon: unknown = { status: 'NONE' }, discount = 0): any => ({ ok: true, evaluatedAt: '2027-01-15T00:00:00.000Z', quote: {
  currency: 'MXN', items: [{ productId: id, quantity: 2, name: 'Pizza de prueba', image: '/images/home/category-pizza.png', unitPrice: 10, lineSubtotal: 20 }],
  subtotal: 20, discount, total: 20 - discount, coupon,
} });

describe('CheckoutService: contrato, dinero y sesión', () => {
  let service: CheckoutService, http: HttpTestingController, auth: AuthService;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(CheckoutService); http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login();
  });
  afterEach(() => http.verify());
  function login(role = 'CLIENT_ROLE', token = 'demo') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, user: { ...user, role }, token, expiresIn: 1800 });
  }
  function invalidInput(value: unknown): void {
    let status = 0; service.quoteCheckout(value as CheckoutQuoteRequest).subscribe({ error: (e: HttpErrorResponse) => status = e.status });
    expect(status).toBe(400); http.expectNone(url);
  }
  it('envía solo datos autorizados normalizados y conserva una copia independiente', () => {
    const input = { items: [{ productId: id.toUpperCase(), quantity: 2 }], couponCode: ' nibiru10 ' };
    let result: CheckoutQuoteResponse | undefined; service.quoteCheckout(input).subscribe(v => result = v);
    const request = http.expectOne(url); expect(request.request.method).toBe('POST');
    expect(request.request.headers.get('Authorization')).toBe('Bearer demo'); expect(request.request.body).toEqual(body('NIBIRU10'));
    input.items[0]!.quantity = 10;
    request.flush(response({ status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 }, 2));
    expect(result!.quote.total).toBe(18); expect(result!.quote.items[0]!.quantity).toBe(2); expect(input.couponCode).toBe(' nibiru10 ');
    expect(Object.isFrozen(result!.quote.items[0])).toBe(true);
  });
  it('omite cupón, distingue rechazo HTTP 200 y admite total cero', () => {
    for (const [request, value] of [[body(), response()], [body('NIBIRU10'), response({ status: 'REJECTED', code: 'NIBIRU10', reason: 'NOT_APPLICABLE', msg: 'No aplicable.' })],
      [body('NIBIRU10'), response({ status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 100 }, 20)]] as const) {
      let result: CheckoutQuoteResponse | undefined; service.quoteCheckout(request).subscribe(v => result = v);
      const req = http.expectOne(url); expect(req.request.body).toEqual(request); req.flush(value); expect(result).toEqual(value);
    }
  });
  const invalids: unknown[] = [null, [], {}, { items: [] }, { items: {} }, { items: [null] },
    ...['', 'g'.repeat(24), 'a'.repeat(23), { $ne: null }].map(productId => ({ items: [{ productId, quantity: 1 }] })),
    ...[0, -1, 0.5, '2', null, true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(quantity => ({ items: [{ productId: id, quantity }] })),
    ...['', 'ab', 'NI BIRU', 'NI_BIRU', 'ß123', 'ı123', 'ＮＩＢＩＲＵ', 'A'.repeat(31), null, 10].map(couponCode => ({ ...body(), couponCode })),
    ...['price', 'subtotal', 'discount', 'total', 'userId', 'role', 'available', 'deliveryType'].map(key => ({ ...body(), [key]: 1 })),
    { items: [{ productId: id, quantity: 1, price: 1 }] }, { items: [{ productId: id }] },
    { items: [{ productId: id, quantity: 1 }, { productId: id.toUpperCase(), quantity: 1 }] },
    { items: [{ productId: id, quantity: Number.MAX_SAFE_INTEGER }, { productId: 'b'.repeat(24), quantity: 1 }] },
  ];
  invalids.forEach((v, i) => it('rechaza solicitud inválida #' + i, () => invalidInput(v)));
  it('admite 100 líneas, rechaza 101 y conserva el rango técnico de unidades', () => {
    const items = Array.from({ length: 101 }, (_, i) => ({ productId: i.toString(16).padStart(24, '0'), quantity: 1 }));
    expect(normalizeCheckoutRequest({ items: items.slice(0, 100) })!.items.length).toBe(100); invalidInput({ items });
    expect(normalizeCheckoutRequest({ items: [{ productId: id, quantity: Number.MAX_SAFE_INTEGER }] })).not.toBeNull();
  });
  const corrupt: [string, (v: any) => void][] = [
    ['campo raíz', v => v.extra = 1], ['ok', v => v.ok = false], ['fecha', v => v.evaluatedAt = '2027-01-15'],
    ['moneda', v => v.quote.currency = 'USD'], ['campo quote', v => v.quote.priceCents = 2000], ['líneas', v => v.quote.items = []],
    ['ID', v => v.quote.items[0].productId = 'b'.repeat(24)], ['ID no canónico', v => v.quote.items[0].productId = id.toUpperCase()],
    ['cantidad', v => v.quote.items[0].quantity = 1], ['nombre', v => v.quote.items[0].name = ' '], ['imagen', v => v.quote.items[0].image = 'https://evil.example/x.png'],
    ['precio negativo', v => v.quote.items[0].unitPrice = -1], ['precio inexacto', v => v.quote.items[0].unitPrice = 0.001],
    ['importe', v => v.quote.items[0].lineSubtotal = 19], ['subtotal', v => v.quote.subtotal = 21], ['total', v => v.quote.total = 19],
    ['descuento negativo', v => v.quote.discount = -1], ['descuento sin cupón', v => { v.quote.discount = 2; v.quote.total = 18; }],
    ['NONE con datos', v => v.quote.coupon.code = 'NIBIRU10'], ['cupón no solicitado', v => v.quote.coupon = { status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 }],
  ];
  corrupt.forEach(([name, mutate]) => it('rechaza DTO incorrecto: ' + name, () => {
    let status = 0; service.quoteCheckout(body()).subscribe({ error: e => status = e.status });
    const value = response(); mutate(value); http.expectOne(url).flush(value); expect(status).toBe(502);
  }));
  it('comprueba orden y todas las líneas', () => {
    let status = 0; service.quoteCheckout({ items: [...body().items, { productId: 'b'.repeat(24), quantity: 2 }] }).subscribe({ error: e => status = e.status });
    const value = response(); value.quote.items.push({ ...value.quote.items[0], productId: 'b'.repeat(24) });
    value.quote.subtotal = value.quote.total = 40; value.quote.items.reverse(); http.expectOne(url).flush(value); expect(status).toBe(502);
  });
  for (const coupon of [{ status: 'NONE' }, { status: 'APPLIED', code: 'OTRO123', discountType: 'PERCENTAGE', value: 10 },
    { status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 101 },
    { status: 'REJECTED', code: 'NIBIRU10', reason: 'INACTIVE', msg: 'No aplicable.' }]) {
    it('vincula el resultado con el código solicitado: ' + JSON.stringify(coupon), () => {
      let status = 0; service.quoteCheckout(body('NIBIRU10')).subscribe({ error: e => status = e.status });
      http.expectOne(url).flush(response(coupon)); expect(status).toBe(502);
    });
  }
  it('comprueba integridad sin recalcular el algoritmo de descuentos', () => {
    let result: CheckoutQuoteResponse | undefined; service.quoteCheckout(body('NIBIRU10')).subscribe(v => result = v);
    http.expectOne(url).flush(response({ status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 }, 1));
    expect(result!.quote.discount).toBe(1);
  });
  it('valida incidencias 409 y reconoce importes fuera de rango', () => {
    const error = { ok: false, msg: 'No disponible.', code: 'CART_UNAVAILABLE', issues: [{ productId: id, code: 'UNAVAILABLE', msg: 'No disponible.' }] };
    let received: HttpErrorResponse | undefined; service.quoteCheckout(body()).subscribe({ error: e => received = e });
    http.expectOne(url).flush(error, { status: 409, statusText: 'Conflict' }); expect(received!.error).toEqual(error);
    service.quoteCheckout(body()).subscribe({ error: e => received = e });
    http.expectOne(url).flush({ ...error, issues: [{ ...error.issues[0], productId: 'b'.repeat(24) }] }, { status: 409, statusText: 'Conflict' }); expect(received!.status).toBe(502);
    service.quoteCheckout(body()).subscribe({ error: e => received = e });
    http.expectOne(url).flush({ ok: false, msg: 'Importe no representable.', code: 'AMOUNT_OUT_OF_RANGE' }, { status: 409, statusText: 'Conflict' }); expect(received!.status).toBe(409);
  });
  it('visitantes y administradores no emiten solicitudes', () => {
    auth.logout(); let status = 0; service.quoteCheckout(body()).subscribe({ error: e => status = e.status }); expect(status).toBe(401);
    login('ADMIN_ROLE'); service.quoteCheckout(body()).subscribe({ error: e => status = e.status }); expect(status).toBe(403); http.expectNone(url);
  });
  it('descarta respuesta y 401 de una sesión reemplazada', () => {
    for (const error of [false, true]) {
      let emitted = false; service.quoteCheckout(body()).subscribe({ next: () => emitted = true, error: () => emitted = true });
      const old = http.expectOne(url); login('CLIENT_ROLE', error ? 'third' : 'second');
      if (error) old.flush({}, { status: 401, statusText: 'Unauthorized' }); else old.flush(response());
      expect(emitted).toBe(false); expect(auth.isAuthenticated()).toBe(true);
    }
  });
  it('una respuesta posterior a logout no restaura datos', () => {
    let emitted = false; service.quoteCheckout(body()).subscribe({ next: () => emitted = true });
    const old = http.expectOne(url); auth.logout(); old.flush(response()); expect(emitted).toBe(false); expect(auth.user()).toBeNull();
  });
});
