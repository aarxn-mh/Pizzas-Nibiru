import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { OrdersPage } from './orders-page';
import { AuthService } from '../../services/auth.service';
import { CartService } from '../../services/cart';
import { OrderService } from '../../services/order.service';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';

@Component({ template: '' }) class Destination {}
const api = environment.apiUrl, endpoint = api + '/orders', id = 'b'.repeat(24);
const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' };
const order = (changes: any = {}): any => ({ id, currency: 'MXN', items: [{ productId: '1'.repeat(24), name: 'Pizza histórica', image: '/images/home/category-pizza.png', quantity: 1, unitPrice: 200, lineSubtotal: 200 }],
  subtotal: 200, discount: 0, total: 200, coupon: null, deliveryType: 'PICKUP', paymentMethod: 'CASH', status: 'PENDING', createdAt: '2027-01-15T00:00:00.000Z', ...changes });
describe('OrdersPage: historial privado y lecturas independientes', () => {
  let fixture: ComponentFixture<OrdersPage>, page: OrdersPage, http: HttpTestingController, auth: AuthService;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [OrdersPage], providers: [provideRouter(['home','login','menu','mi-cuenta'].map(path => ({ path, component: Destination }))),
      provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login(); fixture = TestBed.createComponent(OrdersPage); page = fixture.componentInstance; sync();
  });
  afterEach(() => { fixture.destroy(); http.verify(); });
  function sync() { TestBed.tick(); fixture.detectChanges(); }
  function login(identity = user.id) { auth.login({ email: user.email, password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, user: { ...user, id: identity }, token: 'demo-' + identity, expiresIn: 1800 }); }
  function list(orders: any[] = [order()], page = 1, hasNext = false, status = '') {
    const url = endpoint + '?page=' + page + (status ? '&status=' + status : '');
    http.expectOne(url).flush({ ok: true, orders, pagination: { page, pageSize: 20, hasNext } }); sync();
  }
  it('carga historial vacío confirmado sin consultar catálogo', () => {
    expect(page.loading()).toBe(true); list([]); expect(page.list()!.orders.length).toBe(0); expect(fixture.nativeElement.textContent).toContain('No hay pedidos'); http.expectNone(api + '/products');
  });
  it('muestra datos históricos y estado traducido', () => { list(); expect(fixture.nativeElement.textContent).toContain('Pizza histórica'); expect(fixture.nativeElement.textContent).toContain('Pendiente'); expect(fixture.nativeElement.textContent).toContain('1 pedidos en esta página'); });
  it('filtro reinicia página y cancela lectura anterior', () => {
    const old = http.expectOne(endpoint + '?page=1'); page.changeStatus('READY'); sync(); expect(old.cancelled).toBe(true); expect(page.loading()).toBe(true);
    list([order({ status: 'READY' })], 1, false, 'READY'); expect(page.status()).toBe('READY'); expect(fixture.nativeElement.textContent).toContain('Listo');
    page.changeStatus(''); sync(); list(); expect(page.status()).toBe('');
  });
  it('pagina usando hasNext sin inventar total de páginas', () => {
    const many = Array.from({ length: 20 }, (_, i) => order({ id: (100 - i).toString(16).padStart(24, '0') })); list(many, 1, true);
    page.next(); sync(); list([], 2); expect(page.page()).toBe(2); expect(fixture.nativeElement.textContent).toContain('No hay pedidos');
    page.previous(); sync(); list(); expect(page.page()).toBe(1); page.refresh(); sync(); list(); expect(page.list()!.pagination.page).toBe(1);
  });
  it('detalle histórico con domicilio, total cero y foco restaurado', async () => {
    list(); const trigger = fixture.nativeElement.querySelector('[data-order-id]') as HTMLButtonElement; trigger.click(); sync();
    http.expectOne(endpoint + '/' + id).flush({ ok: true, order: order({ deliveryType: 'DELIVERY', address: 'Calle ficticia 123', coupon: { code: 'TOTAL100', discountType: 'PERCENTAGE', value: 100 }, discount: 200, total: 0 }) }); sync(); await fixture.whenStable();
    expect(page.detail()!.total).toBe(0); expect(fixture.nativeElement.textContent).toContain('Calle ficticia 123'); expect(document.activeElement?.id).toBe('order-detail-title');
    page.closeDetail(); sync(); expect(page.detail()).toBeNull(); expect(document.activeElement).toBe(trigger);
  });
  it('selección nueva cancela detalle anterior y finalize no libera la nueva', () => {
    const second = order({ id: 'a'.repeat(24) }); list([order(), second]); page.openDetail(id); const old = http.expectOne(endpoint + '/' + id);
    page.openDetail(second.id); sync(); expect(old.cancelled).toBe(true); expect(page.loadingDetail()).toBe(true);
    http.expectOne(endpoint + '/' + second.id).flush({ ok: true, order: second }); sync(); expect(page.detail()!.id).toBe(second.id);
  });
  it('actualizar retira detalle y conserva filtro', () => {
    list(); page.openDetail(id); const old = http.expectOne(endpoint + '/' + id); page.refresh(); sync(); expect(old.cancelled).toBe(true); expect(page.selected()).toBeNull(); list();
  });
  for (const status of [0,400,500,503]) it('error ' + status + ' no aparenta historial vacío y permite recuperación', () => {
    const request = http.expectOne(endpoint + '?page=1'); if (!status) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' }); sync();
    expect(page.list()).toBeNull(); expect(page.error()).toBeTruthy(); expect(fixture.nativeElement.textContent).not.toContain('No hay pedidos'); page.refresh(); sync(); list([]); expect(page.error()).toBe('');
  });
  it('404 retira detalle sin convertirlo en éxito', () => { list(); page.openDetail(id); http.expectOne(endpoint + '/' + id).flush({}, { status: 404, statusText: 'Not found' }); sync(); expect(page.detail()).toBeNull(); expect(page.errorDetail()).toContain('Pedido no encontrado'); });
  it('403 retira datos privados y verifica permisos sin cerrar sesión automáticamente', () => {
    const request = http.expectOne(endpoint + '?page=1'); request.flush({}, { status: 403, statusText: 'Forbidden' }); sync(); expect(page.blocked()).toBe(true); expect(page.list()).toBeNull();
    http.expectOne(api + '/auth/me').flush({ ok: true, user }); sync(); expect(auth.isAuthenticated()).toBe(true); expect(page.blocked()).toBe(false); http.expectNone(endpoint + '?page=1'); page.refresh(); sync(); list();
  });
  it('cambio de generación cancela y retira datos privados', () => {
    list(); page.openDetail(id); const old = http.expectOne(endpoint + '/' + id); login('c'.repeat(24)); sync(); expect(old.cancelled).toBe(true); expect(page.detail()).toBeNull(); expect(page.list()).toBeNull(); list([]);
  });
  it('401 pierde sesión sin conservar historial', async () => {
    http.expectOne(endpoint + '?page=1').flush({}, { status: 401, statusText: 'Unauthorized' }); sync(); await fixture.whenStable(); expect(auth.user()).toBeNull(); expect(page.list()).toBeNull(); expect(page.detail()).toBeNull();
  });
  it('consultar no limpia carrito ni toca intentos de compra', () => {
    const cart = TestBed.inject(CartService), ref = cart.items(), service = TestBed.inject(OrderService), attempt = service.attempt(); list(); page.openDetail(id); http.expectOne(endpoint + '/' + id).flush({ ok: true, order: order() }); sync();
    expect(cart.items()).toBe(ref); expect(service.attempt()).toBe(attempt);
  });
});
