import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { OrderService, normalizeOrderRequest } from './order.service';
import { AuthService } from './auth.service';
import { CartService } from './cart';
import { ProductService } from './product';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';

const api = environment.apiUrl, endpoint = api + '/orders', id = '1'.repeat(24);
const image = '/images/home/category-pizza.png';
const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' };
const quote = () => ({ currency: 'MXN', items: [{ productId: id, name: 'Pizza', image, quantity: 2, unitPrice: 10, lineSubtotal: 20 }], subtotal: 20, discount: 0, total: 20, coupon: { status: 'NONE' } });
const body = (): any => ({ items: [{ productId: id, quantity: 2 }], deliveryType: 'PICKUP', paymentMethod: 'CASH', acceptedQuote: quote(), idempotencyKey: crypto.randomUUID() });
const response = (b: any): any => ({ ok: true, msg: 'Pedido registrado.', order: { ...b.acceptedQuote, coupon: b.acceptedQuote.coupon.status === 'NONE' ? null : { code: b.acceptedQuote.coupon.code, discountType: b.acceptedQuote.coupon.discountType, value: b.acceptedQuote.coupon.value },
  id: 'b'.repeat(24), deliveryType: b.deliveryType, ...(b.address ? { address: b.address } : {}), paymentMethod: 'CASH', status: 'PENDING', createdAt: '2027-01-15T00:00:00.000Z' } });
describe('OrderService: intento compartido e idempotencia', () => {
  let service: OrderService, http: HttpTestingController, auth: AuthService, cart: CartService;
  function login(identity = user.id, role = 'CLIENT_ROLE') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo-' + identity, expiresIn: 1800, user: { ...user, id: identity, role } });
  }
  function create(b = body()) { service.createOrder(b, cart.items()).subscribe({ error: () => {} }); return http.expectOne(endpoint); }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(OrderService); http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); cart = TestBed.inject(CartService); login();
    TestBed.inject(ProductService).ensureLoaded().subscribe();
    http.expectOne(api + '/categories').flush({ ok: true, categories: [{ id: '2'.repeat(24), name: 'Pizza', description: 'Demo', image, active: true }] });
    http.expectOne(api + '/products').flush({ ok: true, products: [{ id, categoryId: '2'.repeat(24), name: 'Pizza', description: 'Demo', image, price: 10, active: true, available: true, featured: true }] });
    cart.addProduct(id, 2);
  });
  afterEach(() => http.verify());
  const history = () => ({ ok: true, orders: [response(body()).order], pagination: { page: 1, pageSize: 20, hasNext: false } });
  it('GET construye HttpParams y conserva el carrito', () => {
    const original = cart.items(); let result: any;
    service.getOrders({ status: 'PENDING', page: 2 }).subscribe(v => result = v);
    const request = http.expectOne(endpoint + '?page=2&status=PENDING'); expect(request.request.method).toBe('GET');
    request.flush({ ok: true, orders: [], pagination: { page: 2, pageSize: 20, hasNext: false } }); expect(result.orders).toEqual([]); expect(cart.items()).toBe(original); expect(service.attempt()).toBeNull();
  });
  for (const filters of [null, [], { extra: 1 }, { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '2' }, { page: Number.MAX_SAFE_INTEGER }, { status: '' }, { status: 'Pendiente' }, { status: ['PENDING'] }])
    it('GET rechaza filtros ' + JSON.stringify(filters), () => { let failed = false; service.getOrders(filters as any).subscribe({ error: () => failed = true }); expect(failed).toBe(true); http.expectNone(r => r.url === endpoint); });
  for (const state of ['PENDING','CONFIRMED','PREPARING','READY','DELIVERED','CANCELLED']) it('GET admite estado ' + state, () => {
    service.getOrders({ status: state as any }).subscribe(); const request = http.expectOne(endpoint + '?page=1&status=' + state); const value = history(); value.orders[0].status = state; request.flush(value);
  });
  for (const [label, mutate] of [
    ['extra', (v: any) => v.extra = 1], ['page', (v: any) => v.pagination.page = 2], ['size', (v: any) => v.pagination.pageSize = 10],
    ['next string', (v: any) => v.pagination.hasNext = 'true'], ['next short', (v: any) => v.pagination.hasNext = true],
    ['duplicate', (v: any) => v.orders.push(v.orders[0])], ['too many', (v: any) => v.orders = Array.from({ length: 21 }, () => v.orders[0])],
    ['ascending date', (v: any) => v.orders.push({ ...v.orders[0], id: 'c'.repeat(24), createdAt: '2028-01-15T00:00:00.000Z' })],
    ['ascending id', (v: any) => v.orders.push({ ...v.orders[0], id: 'c'.repeat(24) })], ['private', (v: any) => v.orders[0].requestHash = 'x'],
    ['money', (v: any) => v.orders[0].total = 19], ['address', (v: any) => v.orders[0].address = 'Unexpected'], ['state', (v: any) => v.orders[0].status = 'UNKNOWN'],
  ] as const) it('GET rechaza respuesta ' + label, () => {
    let failed = false; service.getOrders().subscribe({ error: () => failed = true }); const value = structuredClone(history()); mutate(value); http.expectOne(endpoint + '?page=1').flush(value); expect(failed).toBe(true);
  });
  it('GET valida filtro de estado y detalle correspondiente', () => {
    let failed = false; service.getOrders({ status: 'READY' }).subscribe({ error: () => failed = true }); http.expectOne(endpoint + '?page=1&status=READY').flush(history()); expect(failed).toBe(true);
    let result: any; service.getOrderById('B'.repeat(24)).subscribe(v => result = v); http.expectOne(endpoint + '/' + 'b'.repeat(24)).flush({ ok: true, order: history().orders[0] }); expect(result.order.id).toBe('b'.repeat(24));
    failed = false; service.getOrderById('a'.repeat(24)).subscribe({ error: () => failed = true }); http.expectOne(endpoint + '/' + 'a'.repeat(24)).flush({ ok: true, order: history().orders[0] }); expect(failed).toBe(true);
  });
  for (const id of ['bad','a'.repeat(23),'g'.repeat(24),'a'.repeat(24) + '?x=1']) it('GET rechaza ID ' + id, () => { let failed = false; service.getOrderById(id).subscribe({ error: () => failed = true }); expect(failed).toBe(true); http.expectNone(r => r.url.startsWith(endpoint)); });
  it('GET no altera escritura pendiente ni resuelve un intento incierto', () => {
    const b = body(), pending = create(b), original = cart.items(), before = service.attempt();
    service.getOrders().subscribe(); http.expectOne(endpoint + '?page=1').flush(history()); expect(service.attempt()).toBe(before); expect(cart.items()).toBe(original); expect(pending.cancelled).toBe(false);
    pending.error(new ProgressEvent('error')); const uncertain = service.attempt(); service.getOrderById('b'.repeat(24)).subscribe(); http.expectOne(endpoint + '/' + 'b'.repeat(24)).flush({ ok: true, order: history().orders[0] });
    expect(service.attempt()).toBe(uncertain); expect(service.attempt()!.phase).toBe('uncertain'); expect(cart.items()).toBe(original);
  });
  it('GET descarta la respuesta de otra generación', () => {
    let seen = false; service.getOrders().subscribe(() => seen = true); const request = http.expectOne(endpoint + '?page=1'); login('c'.repeat(24)); request.flush(history()); expect(seen).toBe(false);
  });
  for (const status of [201,200]) it('valida y confirma HTTP ' + status, () => {
    const b = body(), original = cart.items(), request = create(b); expect(request.request.method).toBe('POST'); expect(request.request.headers.get('Authorization')).toBe('Bearer demo-' + user.id);
    expect(request.request.body).toEqual(b); expect(service.attempt()!.cartRef).toBe(original); expect(Object.isFrozen(request.request.body.acceptedQuote.items[0])).toBe(true);
    b.items[0].quantity = 9; request.flush(response(request.request.body), { status, statusText: 'OK' });
    expect(service.attempt()!.phase).toBe('confirmed'); expect(service.attempt()!.httpStatus).toBe(status); expect(cart.items()).toEqual([]);
  });
  const invalid: [string, (b: any) => void][] = [
    ['empty', b => b.items = []], ['extra', b => b.userId = user.id], ['quantity', b => b.items[0].quantity = '2'], ['zero', b => b.items[0].quantity = 0],
    ['uuid', b => b.idempotencyKey = 'bad'], ['address pickup', b => b.address = null], ['delivery missing', b => b.deliveryType = 'DELIVERY'],
    ['delivery long', b => { b.deliveryType = 'DELIVERY'; b.address = '😀'.repeat(501); }], ['cash', b => b.paymentMethod = 'CARD'],
    ['quote total', b => b.acceptedQuote.total = 19], ['quote extra', b => b.acceptedQuote.items[0].extra = true],
    ['quote quantity', b => b.acceptedQuote.items[0].quantity = 1], ['quote currency', b => b.acceptedQuote.currency = 'USD'],
    ['coupon', b => b.couponCode = 'INVALID'], ['coupon rejected', b => b.acceptedQuote.coupon = { status: 'REJECTED' }],
    ['duplicate', b => b.items.push(b.items[0])], ['unit price string', b => b.acceptedQuote.items[0].unitPrice = '10'],
  ];
  invalid.forEach(([label, mutate]) => it('rechaza antes de HTTP: ' + label, () => { const b = body(); mutate(b); expect(normalizeOrderRequest(b)).toBeNull(); service.createOrder(b, cart.items()).subscribe({ error: () => {} }); http.expectNone(endpoint); }));
  it('dirección Unicode y total cero', () => {
    const b = body(); b.deliveryType = 'DELIVERY'; b.address = '😀'.repeat(500); b.couponCode = 'TOTAL100'; b.acceptedQuote.coupon = { status: 'APPLIED', code: 'TOTAL100', discountType: 'PERCENTAGE', value: 100 }; b.acceptedQuote.discount = 20; b.acceptedQuote.total = 0;
    create(b).flush(response(b)); expect(service.attempt()!.response!.order.total).toBe(0); expect(cart.items()).toEqual([]);
  });
  it('bloquea dobles envíos y suscripciones adicionales no compran', () => {
    const b = body(), observable = service.createOrder(b, cart.items()); observable.subscribe(); observable.subscribe(); const request = http.expectOne(endpoint);
    service.createOrder(body(), cart.items()).subscribe({ error: () => {} }); http.expectNone(endpoint); request.flush(response(b));
  });
  for (const status of [0,500,503]) it('resultado incierto HTTP ' + status + ' conserva clave y selección', () => {
    const b = body(), request = create(b); if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    expect(service.attempt()!.phase).toBe('uncertain'); expect(cart.items().length).toBe(1);
    service.createOrder(body(), cart.items()).subscribe({ error: () => {} }); http.expectNone(endpoint);
    service.retryOrder().subscribe(); const retry = http.expectOne(endpoint); expect(retry.request.body).toBe(request.request.body); expect(retry.request.body.idempotencyKey).toBe(b.idempotencyKey);
    retry.flush(response(b), { status: 200, statusText: 'OK' }); expect(service.attempt()!.phase).toBe('confirmed');
  });
  const corrupt: [string, (v: any) => void][] = [ ['id', v => v.order.id = 'bad'], ['private', v => v.order.requestHash = 'secret'], ['total', v => v.order.total = 19],
    ['date', v => v.order.createdAt = 'bad'], ['status', v => v.order.status = 'UNKNOWN'], ['delivery', v => v.order.deliveryType = 'DELIVERY'], ['name', v => v.order.items[0].name = 'Different'], ['extra line', v => v.order.items[0].extra = 1] ];
  corrupt.forEach(([label, mutate]) => it('DTO incorrecto queda incierto: ' + label, () => { const b = body(), request = create(b), value = structuredClone(response(b)); mutate(value); request.flush(value); expect(service.attempt()!.phase).toBe('uncertain'); expect(cart.items().length).toBe(1); }));
  it('conserva carrito nuevo aunque vuelva a cantidades iguales', () => {
    const b = body(), request = create(b); cart.addProduct(id); cart.decreaseQuantity(id); expect(cart.items()).not.toBe(service.attempt()!.cartRef);
    request.flush(response(b)); expect(service.attempt()!.phase).toBe('confirmed'); expect(cart.totalQuantity()).toBe(2);
  });
  it('desuscribirse de la vista no cancela escritura', () => {
    const b = body(), subscription = service.createOrder(b, cart.items()).subscribe(), request = http.expectOne(endpoint); subscription.unsubscribe(); expect(request.cancelled).toBe(false);
    expect(TestBed.inject(OrderService).attempt()!.phase).toBe('pending'); request.flush(response(b)); expect(service.attempt()!.phase).toBe('confirmed');
  });
  it('otra sesión oculta datos y descarta una respuesta tardía', () => { const b = body(), request = create(b); login('c'.repeat(24)); expect(service.attempt()).toBeNull(); request.flush(response(b)); expect(service.attempt()).toBeNull(); });
  it('un conflicto posterior no libera un resultado incierto', () => {
    const b = body(); create(b).error(new ProgressEvent('error')); service.retryOrder().subscribe(); http.expectOne(endpoint).flush({ ok: false, msg: 'Cambió', code: 'QUOTE_CHANGED', evaluatedAt: '2027-01-15T00:00:00.000Z', quote: quote() }, { status: 409, statusText: 'Conflict' });
    expect(service.attempt()!.phase).toBe('uncertain'); expect(service.attempt()!.uncertain).toBe(true); expect(service.blocked()).toBe(true); expect(cart.items().length).toBe(1);
  });
  for (const code of ['QUOTE_CHANGED','COUPON_REJECTED','CART_UNAVAILABLE','AMOUNT_OUT_OF_RANGE','IDEMPOTENCY_CONFLICT']) it('conflicto ' + code, () => {
    const b = body(); if (code === 'COUPON_REJECTED') { b.couponCode = 'NIBIRU10'; b.acceptedQuote.coupon = { status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 }; b.acceptedQuote.discount = 2; b.acceptedQuote.total = 18; }
    const request = create(b), error: any = { ok: false, msg: 'Cambió', code };
    if (['QUOTE_CHANGED','COUPON_REJECTED'].includes(code)) { error.quote = quote(); if (code === 'COUPON_REJECTED') error.quote.coupon = { status: 'REJECTED', code: 'NIBIRU10', reason: 'NOT_APPLICABLE', msg: 'No aplicable.' }; error.evaluatedAt = '2027-01-15T00:00:00.000Z'; }
    if (code === 'CART_UNAVAILABLE') error.issues = [{ productId: id, code: 'UNAVAILABLE', msg: 'No disponible.' }];
    request.flush(error, { status: 409, statusText: 'Conflict' }); expect(service.attempt()!.phase).toBe(code === 'IDEMPOTENCY_CONFLICT' ? 'blocked' : 'rejected'); expect(cart.items().length).toBe(1);
  });
});
