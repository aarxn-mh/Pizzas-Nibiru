import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, TestRequest } from '@angular/common/http/testing';
import { AuthService } from '../../services/auth.service';
import { CartService } from '../../services/cart';
import { ProductService } from '../../services/product';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { CheckoutPage } from './checkout-page';

@Component({ template: '' }) class Destination {}
const api = environment.apiUrl, url = api + '/checkout/quote';
const category = { id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true };
const product = { id: '1'.repeat(24), categoryId: category.id, name: 'Pizza clásica', description: 'Prueba', image: category.image, price: 189, active: true, available: true, featured: true };
const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' };

describe('CheckoutPage con servicios reales y HTTP controlado', () => {
  let fixture: ComponentFixture<CheckoutPage>, page: CheckoutPage, http: HttpTestingController, auth: AuthService, cart: CartService;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CheckoutPage], providers: [provideRouter(['home', 'login', 'carrito', 'menu'].map(path => ({ path, component: Destination }))),
      provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); cart = TestBed.inject(CartService);
  });
  afterEach(() => { fixture?.destroy(); http.verify(); });
  function login(id = user.id, role = 'CLIENT_ROLE') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo-' + id, expiresIn: 1800, user: { ...user, id, role } });
  }
  function catalog(products = [product]) {
    http.expectOne(api + '/categories').flush({ ok: true, categories: [category] }); http.expectOne(api + '/products').flush({ ok: true, products });
  }
  function sync() { TestBed.tick(); fixture.detectChanges(); }
  function open(empty = false) {
    login(); TestBed.inject(ProductService).ensureLoaded().subscribe(); catalog(); if (!empty) cart.addProduct(product.id, 2);
    fixture = TestBed.createComponent(CheckoutPage); page = fixture.componentInstance; sync();
  }
  function reply(request: TestRequest, coupon: any = { status: 'NONE' }, discount = 0, price = 189) {
    const items = request.request.body.items.map((item: any) => ({ ...item, name: product.name, image: product.image, unitPrice: price, lineSubtotal: item.quantity * price }));
    const subtotal = items.reduce((sum: number, item: any) => sum + item.lineSubtotal, 0);
    request.flush({ ok: true, evaluatedAt: '2027-01-15T00:00:00.000Z', quote: { currency: 'MXN', items, subtotal, discount, total: subtotal - discount, coupon } }); sync();
  }
  function ready() { open(); reply(http.expectOne(url)); }
  function typeCode(value: string) { page.couponForm.controls.code.setValue(value); sync(); }
  function finishOrder(status = 201) {
    const request = http.expectOne(api + '/orders'), b = request.request.body;
    request.flush({ ok: true, msg: 'Pedido registrado.', order: { ...b.acceptedQuote,
      coupon: b.acceptedQuote.coupon.status === 'NONE' ? null : { code: b.acceptedQuote.coupon.code, discountType: b.acceptedQuote.coupon.discountType, value: b.acceptedQuote.coupon.value },
      id: 'b'.repeat(24), status: 'PENDING', createdAt: '2027-01-15T00:00:00.000Z', deliveryType: b.deliveryType,
      ...(b.address ? { address: b.address } : {}), paymentMethod: 'CASH' } }, { status, statusText: 'OK' }); sync();
  }
  it('confirma, limpia y mantiene comprobante antes de la rama vacía', () => {
    ready(); fixture.nativeElement.querySelector('.confirm-button').click(); sync(); expect(page.canConfirm()).toBe(false);
    page.confirmOrder(); finishOrder(); http.expectNone(api + '/orders'); expect(cart.items()).toEqual([]);
    expect(fixture.nativeElement.querySelector('#order-registered-title').textContent).toContain('¡Pedido registrado!');
    expect(fixture.nativeElement.querySelector('a[href="/mis-pedidos"]').textContent).toContain('Ver mis pedidos');
    expect(fixture.nativeElement.textContent).toContain('Pendiente de aceptación'); expect(fixture.nativeElement.textContent).not.toContain('Tu carrito está vacío');
  });
  it('valida dirección en puntos de código y omite address al recoger', () => {
    ready(); page.deliveryForm.controls.deliveryType.setValue('DELIVERY'); page.deliveryForm.controls.address.setValue('😀'.repeat(501)); sync(); expect(page.canConfirm()).toBe(false);
    page.deliveryForm.controls.address.setValue('😀'.repeat(500)); sync(); expect(page.canConfirm()).toBe(true);
    page.deliveryForm.controls.deliveryType.setValue('PICKUP'); sync(); page.confirmOrder(); const r = http.expectOne(api + '/orders'); expect(r.request.body.address).toBeUndefined(); r.error(new ProgressEvent('error')); sync();
  });
  it('recupera el envío y comprobante después de destruir y recrear Checkout', () => {
    ready(); page.confirmOrder(); const request = http.expectOne(api + '/orders'); fixture.destroy(); expect(request.cancelled).toBe(false);
    fixture = TestBed.createComponent(CheckoutPage); page = fixture.componentInstance; sync(); const extraQuote = http.match(url); extraQuote.forEach(r => reply(r));
    expect(page.orders.attempt()!.phase).toBe('pending'); const b = request.request.body;
    request.flush({ ok: true, msg: 'Pedido registrado.', order: { ...b.acceptedQuote, coupon: null, id: 'b'.repeat(24), status: 'PENDING', createdAt: '2027-01-15T00:00:00.000Z', deliveryType: 'PICKUP', paymentMethod: 'CASH' } }); sync();
    expect(fixture.nativeElement.textContent).toContain('¡Pedido registrado!'); expect(cart.items().length).toBe(0);
  });
  it('conflicto actualiza importes y exige otro clic explícito con clave nueva', () => {
    ready(); page.confirmOrder(); const first = http.expectOne(api + '/orders'), firstKey = first.request.body.idempotencyKey;
    first.flush({ ok: false, msg: 'Cambió la cotización.', code: 'QUOTE_CHANGED', evaluatedAt: '2027-01-15T00:00:00.000Z', quote: { ...first.request.body.acceptedQuote,
      items: [{ ...first.request.body.acceptedQuote.items[0], unitPrice: 200, lineSubtotal: 400 }], subtotal: 400, total: 400 } }, { status: 409, statusText: 'Conflict' }); sync();
    expect(page.quote()!.quote.total).toBe(400); expect(page.canConfirm()).toBe(true); http.expectNone(api + '/orders');
    page.confirmOrder(); const next = http.expectOne(api + '/orders'); expect(next.request.body.idempotencyKey).not.toBe(firstKey); next.error(new ProgressEvent('error')); sync();
  });
  it('respuesta perdida bloquea compra nueva y permite recuperar con la clave original', () => {
    ready(); page.confirmOrder(); const first = http.expectOne(api + '/orders'), b = first.request.body; first.error(new ProgressEvent('error')); sync();
    expect(page.canConfirm()).toBe(false); expect(cart.totalQuantity()).toBe(2); page.retryOrder(); const retry = http.expectOne(api + '/orders'); expect(retry.request.body).toBe(b); retry.error(new ProgressEvent('error')); sync();
  });

  it('carrito vacío no solicita cotización', () => {
    open(true); http.expectNone(url); expect(fixture.nativeElement.textContent).toContain('Tu carrito está vacío'); expect(page.canConfirmLater()).toBe(false);
  });
  it('solicita una sola cotización inicial sin cupón y no limpia cantidades', () => {
    open(); const request = http.expectOne(url); expect(request.request.body).toEqual({ items: [{ productId: product.id, quantity: 2 }] });
    sync(); http.expectNone(url); expect(page.pending()).toBe(true); reply(request);
    expect(page.state().phase).toBe('ready'); expect(page.quote()!.quote.total).toBe(378); expect(cart.totalQuantity()).toBe(2);
    expect(fixture.nativeElement.querySelector('.confirm-button').disabled).toBe(false); expect(page.canConfirmLater()).toBe(true);
    http.expectNone(request => request.url.includes('orders'));
  });
  it('dirección condicional, texto trim y pago CASH', () => {
    ready(); expect(page.deliveryForm.valid).toBe(true); expect(page.deliveryForm.controls.paymentMethod.value).toBe('CASH');
    page.deliveryForm.controls.deliveryType.setValue('DELIVERY'); sync(); expect(page.deliveryForm.invalid).toBe(true); expect(page.canConfirmLater()).toBe(false);
    page.deliveryForm.controls.address.setValue('   '); page.deliveryForm.controls.address.markAsTouched(); sync(); expect(page.addressError()).toBe(true);
    expect(fixture.nativeElement.querySelector('#checkout-address-error')).not.toBeNull();
    page.deliveryForm.controls.address.setValue('Calle de prueba 10'); sync(); expect(page.canConfirmLater()).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Efectivo al recibir');
    page.deliveryForm.controls.deliveryType.setValue('PICKUP'); page.deliveryForm.controls.address.setValue(''); sync();
    expect(page.deliveryForm.valid).toBe(true); expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
  });
  for (const type of ['PERCENTAGE', 'FIXED_AMOUNT']) it('aplica cupón ' + type + ' con dirección incompleta', () => {
    ready(); page.deliveryForm.controls.deliveryType.setValue('DELIVERY'); typeCode(' nibiru10 '); http.expectNone(url);
    expect(page.quote()).toBeNull(); page.applyCoupon(); const request = http.expectOne(url); expect(request.request.body.couponCode).toBe('NIBIRU10');
    reply(request, { status: 'APPLIED', code: 'NIBIRU10', discountType: type, value: 10 }, 10);
    expect(page.quote()!.quote.discount).toBe(10); expect(page.deliveryForm.invalid).toBe(true); expect(page.canConfirmLater()).toBe(false);
  });
  it('rechazo HTTP 200 conserva precios pero impide la futura confirmación', () => {
    ready(); typeCode('NOEXISTE'); page.applyCoupon(); reply(http.expectOne(url), { status: 'REJECTED', code: 'NOEXISTE', reason: 'NOT_APPLICABLE', msg: 'El cupón no puede aplicarse en este momento.' });
    expect(page.state().phase).toBe('ready'); expect(page.quote()!.quote.subtotal).toBe(378); expect(page.canConfirmLater()).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Corrige o retira');
    page.removeCoupon(); const request = http.expectOne(url); expect(request.request.body.couponCode).toBeUndefined(); reply(request);
    expect(page.quote()!.quote.coupon.status).toBe('NONE'); expect(page.canConfirmLater()).toBe(true);
  });
  it('100% y total cero permiten confirmar un pedido', () => {
    ready(); typeCode('NIBIRU100'); page.applyCoupon(); reply(http.expectOne(url), { status: 'APPLIED', code: 'NIBIRU100', discountType: 'PERCENTAGE', value: 100 }, 378);
    expect(page.quote()!.quote.total).toBe(0); expect(page.canConfirmLater()).toBe(true); expect(fixture.nativeElement.querySelector('.confirm-button').disabled).toBe(false);
  });
  it('editar código invalida el descuento sin solicitudes automáticas', () => {
    ready(); typeCode('NIBIRU10'); page.applyCoupon(); reply(http.expectOne(url), { status: 'APPLIED', code: 'NIBIRU10', discountType: 'PERCENTAGE', value: 10 }, 10);
    typeCode('OTRO123'); expect(page.quote()).toBeNull(); expect(page.state().phase).toBe('stale'); expect(page.canConfirmLater()).toBe(false); http.expectNone(url);
    expect(fixture.nativeElement.textContent).not.toContain('NIBIRU10 aplicado');
  });
  it('rechaza códigos incorrectos antes de HTTP', () => {
    ready(); typeCode('ß123'); page.applyCoupon(); http.expectNone(url); expect(page.couponForm.invalid).toBe(true);
  });
  it('retirar cupón cancela la solicitud anterior y su finalize no libera la nueva', () => {
    ready(); typeCode('NIBIRU10'); page.applyCoupon(); const old = http.expectOne(url);
    page.removeCoupon(); const current = http.expectOne(url); expect(old.cancelled).toBe(true); expect(page.pending()).toBe(true);
    reply(current); expect(page.quote()!.quote.coupon.status).toBe('NONE');
  });
  it('cambios de cantidades cancelan solicitudes y dejan importes sin confirmar', () => {
    open(); const old = http.expectOne(url); cart.increaseQuantity(product.id); sync();
    expect(old.cancelled).toBe(true); expect(page.quote()).toBeNull(); http.expectNone(url);
    page.updateQuote(); catalog(); const current = http.expectOne(url); expect(current.request.body.items[0].quantity).toBe(3); reply(current);
    expect(page.quote()!.quote.total).toBe(567);
  });
  it('conserva precios confirmados por Express e informa cambios sin alterar el catálogo', () => {
    open(); reply(http.expectOne(url), { status: 'NONE' }, 0, 200);
    expect(page.state().priceChanged).toBe(true); expect(page.quote()!.quote.total).toBe(400);
    expect(TestBed.inject(ProductService).getProductById(product.id)!.price).toBe(189); expect(cart.totalQuantity()).toBe(2);
  });
  it('cambios conocidos en el catálogo invalidan la cotización sin bucles', () => {
    ready(); cart.refreshProducts().subscribe(); sync(); expect(page.quote()).toBeNull(); catalog([{ ...product, price: 200 }]); sync();
    expect(page.quote()).toBeNull(); http.expectNone(url); expect(page.canConfirmLater()).toBe(false);
    page.updateQuote(); catalog([{ ...product, price: 200 }]); reply(http.expectOne(url), { status: 'NONE' }, 0, 200); expect(page.state().priceChanged).toBe(true);
  });
  it('actualizar evita solicitudes duplicadas y renueva el catálogo con sus operaciones existentes', () => {
    ready(); page.updateQuote(); page.updateQuote(); catalog(); const request = http.expectOne(url); sync(); http.expectNone(url); reply(request);
  });
  for (const status of [0, 400, 413, 415, 500, 502, 503]) it('error ' + status + ' no inventa un total ni pierde el formulario', () => {
    ready(); page.deliveryForm.controls.deliveryType.setValue('DELIVERY'); page.deliveryForm.controls.address.setValue('Dirección de prueba');
    page.updateQuote(); catalog(); const request = http.expectOne(url);
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' }); sync();
    expect(page.state().phase).toBe('error'); expect(page.quote()).toBeNull(); expect(page.deliveryForm.controls.address.value).toBe('Dirección de prueba');
    expect(cart.totalQuantity()).toBe(2); expect(page.canConfirmLater()).toBe(false);
  });
  it('409 identifica incidencias sin subtotal parcial', () => {
    open(); http.expectOne(url).flush({ ok: false, msg: 'No disponible.', code: 'CART_UNAVAILABLE', issues: [{ productId: product.id, code: 'UNAVAILABLE', msg: 'No disponible.' }] }, { status: 409, statusText: 'Conflict' }); sync();
    expect(page.state().phase).toBe('issues'); expect(page.lineIssue(product.id)).toBe('No disponible.'); expect(page.quote()).toBeNull(); expect(cart.totalQuantity()).toBe(2);
  });
  it('AMOUNT_OUT_OF_RANGE explica la corrección de cantidades', () => {
    open(); http.expectOne(url).flush({ ok: false, msg: 'Importe no representable.', code: 'AMOUNT_OUT_OF_RANGE' }, { status: 409, statusText: 'Conflict' }); sync();
    expect(page.state().message).toContain('de manera fiable'); expect(page.quote()).toBeNull();
  });
  it('403 conserva sesión y verifica /me antes de permitir otra cotización', () => {
    open(); http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' }); const permission = http.expectOne(api + '/auth/me');
    expect(auth.isAuthenticated()).toBe(true); permission.flush({ ok: true, user }); sync(); expect(page.state().phase).toBe('error');
    page.updateQuote(); catalog(); reply(http.expectOne(url)); expect(page.canConfirmLater()).toBe(true);
  });
  it('403 y permisos temporalmente inaccesibles vuelven a comprobar /me al reintentar', () => {
    open(); http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' }); http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); sync();
    page.updateQuote(); http.expectNone(url); http.expectOne(api + '/auth/me').flush({ ok: true, user }); catalog(); reply(http.expectOne(url));
  });
  it('401 limpia cotización, datos y borradores, y conserva las reglas de limpieza del carrito', async () => {
    ready(); page.deliveryForm.controls.deliveryType.setValue('DELIVERY'); page.deliveryForm.controls.address.setValue('Dirección privada');
    page.updateQuote(); catalog(); http.expectOne(url).flush({}, { status: 401, statusText: 'Unauthorized' }); sync(); await fixture.whenStable();
    expect(page.customer()).toBeNull(); expect(page.quote()).toBeNull(); expect(page.deliveryForm.controls.address.value).toBe('');
    expect(cart.items()).toEqual([]); expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fcheckout');
  });
  it('cambio de identidad cancela respuestas y borra el borrador anterior', () => {
    open(); const old = http.expectOne(url); page.deliveryForm.controls.address.setValue('Dirección anterior'); login('b'.repeat(24)); sync();
    expect(old.cancelled).toBe(true); expect(page.deliveryForm.controls.address.value).toBe(''); expect(page.quote()).toBeNull(); expect(cart.items()).toEqual([]);
  });
  it('logout respeta el destino Home', async () => {
    ready(); auth.logout(); sync(); await fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/home'); expect(page.customer()).toBeNull();
  });
  it('más de 100 líneas se explican sin cotizar ni eliminar productos', () => {
    open(true); cart.refreshProducts().subscribe();
    const products = Array.from({ length: 101 }, (_, i) => ({ ...product, id: i.toString(16).padStart(24, '0'), name: 'Producto ' + i }));
    catalog(products); products.forEach(p => cart.addProduct(p.id)); sync();
    expect(page.tooManyLines()).toBe(true); expect(page.canConfirmLater()).toBe(false); expect(cart.items().length).toBe(101);
    expect(fixture.nativeElement.textContent).toContain('100 productos distintos'); http.expectNone(url);
  });
});
