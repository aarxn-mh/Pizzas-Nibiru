import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { ProductService } from '../../services/product';
import { CartService } from '../../services/cart';
import { AuthService } from '../../services/auth.service';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
const api = environment.apiUrl;
const category = { id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true };
const otherCategory = { ...category, id: '4'.repeat(24), name: 'Pastas' };
const product = { id: '1'.repeat(24), name: 'Pizza clásica', description: 'Prueba', price: 189, image: category.image, categoryId: category.id, active: true, available: true, featured: true };
const other = { ...product, id: '3'.repeat(24), name: 'Pasta', categoryId: otherCategory.id, price: 129, available: false };
const notFeatured = { ...product, id: '5'.repeat(24), name: 'Pizza sencilla', featured: false };
import { CartPage } from './cart-page';
describe('CartPage HTTP', () => {
  let http: HttpTestingController;
  beforeEach(() => { TestBed.configureTestingModule({ providers: [provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] }); http = TestBed.inject(HttpTestingController); });
  afterEach(() => http.verify());
  function finish(products = [product, other, notFeatured], categories = [category, otherCategory]) {
    http.expectOne(api + '/categories').flush({ ok: true, categories }); http.expectOne(api + '/products').flush({ ok: true, products });
  }
  function login(role = 'CLIENT_ROLE') {
    TestBed.inject(AuthService).login({ email: 'a@example.com', password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800,
      user: { id: 'client', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role } });
  }

  async function open() { const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/carrito', CartPage); finish(); await harness.fixture.whenStable(); return { harness, page }; }
  function select() { login(); TestBed.inject(CartService).addProduct(product.id, 2); TestBed.inject(CartService).addProduct(notFeatured.id); }
  it('shows a public empty cart without examples or a fake checkout', async () => {
    const { harness } = await open(); expect(harness.routeNativeElement!.textContent).toContain('Tu carrito está vacío'); expect(harness.routeNativeElement!.querySelector('.example-button')).toBeNull(); expect(harness.routeNativeElement!.querySelector('.access-note')).toBeNull(); expect(harness.routeNativeElement!.querySelector('a[href*="checkout"]')).toBeNull();
  });
  it('updates quantities and subtotal in the DOM, removes and clears', async () => {
    const { harness } = await open(); select(); await harness.fixture.whenStable(); const first = harness.routeNativeElement!.querySelector('.cart-item')!;
    (first.querySelector('.quantity-control button:last-child') as HTMLButtonElement).click(); await harness.fixture.whenStable(); expect(first.querySelector('.quantity')!.textContent).toBe('3'); expect(TestBed.inject(CartService).subtotal()).toBe(756);
    (first.querySelector('.quantity-control button') as HTMLButtonElement).click(); (first.querySelector('.remove-button') as HTMLButtonElement).click(); await harness.fixture.whenStable(); expect(harness.routeNativeElement!.querySelectorAll('.cart-item').length).toBe(1);
    (harness.routeNativeElement!.querySelector('.clear-button') as HTMLButtonElement).click(); await harness.fixture.whenStable(); expect(harness.routeNativeElement!.textContent).toContain('Tu carrito está vacío');
  });
  it('preserves quantities and distinguishes null from zero after errors and recovery', async () => {
    const { harness, page } = await open(); select(); page.refresh(); await harness.fixture.whenStable(); expect(harness.routeNativeElement!.textContent).toContain('Subtotal sin verificar'); expect(harness.routeNativeElement!.textContent).not.toContain('null');
    http.expectOne(api + '/categories').flush({ ok: true, categories: [category] }); http.expectOne(api + '/products').error(new ProgressEvent('error')); await harness.fixture.whenStable(); expect(TestBed.inject(CartService).totalQuantity()).toBe(3); expect(harness.routeNativeElement!.querySelectorAll('.cart-item').length).toBe(2);
    page.refresh(); finish([{ ...product, available: false }]); await harness.fixture.whenStable(); expect(TestBed.inject(CartService).subtotal()).toBe(0); expect(harness.routeNativeElement!.textContent).toContain('0.00'); expect(harness.routeNativeElement!.textContent).toContain('Producto no disponible en el catálogo público'); expect(harness.routeNativeElement!.querySelectorAll('.remove-button').length).toBe(2);
  });
  it('blocks increases on hidden lines while still allowing decreases', async () => {
    const { harness, page } = await open(); select(); page.refresh(); finish([], []); await harness.fixture.whenStable();
    const first = harness.routeNativeElement!.querySelector('.cart-item')!; expect((first.querySelector('.quantity-control button:last-child') as HTMLButtonElement).disabled).toBe(true); (first.querySelector('.quantity-control button') as HTMLButtonElement).click(); await harness.fixture.whenStable(); expect(TestBed.inject(CartService).totalQuantity()).toBe(2);
  });
  it('retains lines across navigation and verifies the catalog again on reentry', async () => {
    const { harness, page } = await open(); select(); await harness.navigateByUrl('/menu'); finish(); const next = await harness.navigateByUrl('/carrito', CartPage); expect(next).not.toBe(page); finish(); await harness.fixture.whenStable(); expect(TestBed.inject(CartService).items().length).toBe(2);
  });
  it('redirects administrators on direct entry without constructing CartPage', async () => {
    login('ADMIN_ROLE'); const harness = await RouterTestingHarness.create(); await harness.navigateByUrl('/carrito'); finish();
    await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/home'); expect(harness.routeNativeElement!.querySelector('.cart-page')).toBeNull();
    expect(TestBed.inject(CartService).addProduct(product.id)).toBe(false);
  });
  it('redirects and clears if a client becomes admin while the cart stays open', async () => {
    const { harness } = await open(); select(); const auth = TestBed.inject(AuthService); auth.getMe().subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...auth.user(), role: 'ADMIN_ROLE' } });
    await harness.fixture.whenStable(); finish(); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/home'); expect(TestBed.inject(CartService).items()).toEqual([]);
  });
  it('lets a guest manage quantities then continue to a safe login return', async () => {
    const { harness } = await open(); const cart = TestBed.inject(CartService); cart.addProduct(product.id, 2); await harness.fixture.whenStable();
    (harness.routeNativeElement!.querySelector('.quantity-control button:last-child') as HTMLButtonElement).click(); await harness.fixture.whenStable();
    expect(cart.totalQuantity()).toBe(3); (harness.routeNativeElement!.querySelector('.continue-button') as HTMLButtonElement).click();
    await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fcheckout'); expect(cart.totalQuantity()).toBe(3);
  });
  it('conserva bloqueos por precios pendientes o incidencias también para clientes', async () => {
    const { harness, page } = await open(); const cart = TestBed.inject(CartService); cart.addProduct(product.id); page.refresh(); await harness.fixture.whenStable();
    expect((harness.routeNativeElement!.querySelector('.continue-button') as HTMLButtonElement).disabled).toBe(true);
    finish([{ ...product, available: false }]); await harness.fixture.whenStable(); expect(cart.canContinue()).toBe(false);
    page.continueOrder(); expect(TestBed.inject(Router).url).toBe('/carrito');
    login(); await harness.fixture.whenStable(); expect((harness.routeNativeElement!.querySelector('.continue-button') as HTMLButtonElement).disabled).toBe(true);
    expect(harness.routeNativeElement!.textContent).not.toContain('checkout están pendientes');
  });
  it('cliente continúa a Checkout después del guard sin modificar cantidades', async () => {
    const { harness, page } = await open(); select(); page.continueOrder(); await new Promise(resolve => setTimeout(resolve, 0));
    http.expectOne(api + '/auth/me').flush({ ok: true, user: TestBed.inject(AuthService).user() }); await harness.fixture.whenStable();
    const request = http.expectOne(api + '/checkout/quote'); expect(request.request.body.items.map((item: any) => item.quantity)).toEqual([2, 1]);
    request.flush({ ok: true, evaluatedAt: '2027-01-15T00:00:00.000Z', quote: { currency: 'MXN', items: [product, notFeatured].map((p, i) =>
      ({ productId: p.id, quantity: i === 0 ? 2 : 1, name: p.name, image: p.image, unitPrice: p.price, lineSubtotal: p.price * (i === 0 ? 2 : 1) })),
      subtotal: 567, discount: 0, total: 567, coupon: { status: 'NONE' } } }); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/checkout'); expect(TestBed.inject(CartService).totalQuantity()).toBe(3);
  });
});
