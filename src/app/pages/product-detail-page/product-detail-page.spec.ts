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
import { ProductDetailPage } from './product-detail-page';
import { Header } from '../../components/header/header';
describe('ProductDetailPage HTTP', () => {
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

  async function open(current = product, role?: string) {
    if (role) login(role); const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/producto/' + current.id, ProductDetailPage); await Promise.resolve(); finish(); http.expectOne(api + '/products/' + current.id).flush({ ok: true, product: current }); await harness.fixture.whenStable(); return { harness, page };
  }
  it('shows public photo, name, category and MXN price', async () => {
    const { harness, page } = await open(); expect(page.product()?.id).toBe(product.id); expect(harness.routeNativeElement!.querySelector('h1')!.textContent).toBe(product.name); expect(harness.routeNativeElement!.querySelector('.category')!.textContent).toContain(category.name); expect(harness.routeNativeElement!.textContent).toContain('189.00'); expect(harness.routeNativeElement!.querySelector('.product-image')!.getAttribute('src')).toBe(product.image);
  });
  it('allows visitors to select and add without a login invitation', async () => {
    const { harness, page } = await open(); page.increaseQuantity();
    (harness.routeNativeElement!.querySelector('.add-button') as HTMLButtonElement).click(); await harness.fixture.whenStable();
    expect(TestBed.inject(CartService).totalQuantity()).toBe(2); expect(page.feedback()).toContain('Producto agregado');
    expect(harness.routeNativeElement!.querySelector('a[href="/login"]')).toBeNull();
  });
  it('hides all purchase controls for admins while keeping unit price and product information', async () => {
    const { harness, page } = await open(product, 'ADMIN_ROLE'); page.addToCart(); await harness.fixture.whenStable();
    expect(TestBed.inject(CartService).items()).toEqual([]); expect(page.feedback()).toBe('');
    for (const selector of ['.quantity-control', '.selection-subtotal', '.add-button', '.cart-link', '.access-note']) expect(harness.routeNativeElement!.querySelector(selector)).toBeNull();
    expect(harness.routeNativeElement!.textContent).toContain(product.name); expect(harness.routeNativeElement!.textContent).toContain('189.00');
  });
  it('removes purchase controls immediately if /me changes a client into admin', async () => {
    const { harness } = await open(product, 'CLIENT_ROLE'); const auth = TestBed.inject(AuthService);
    TestBed.inject(CartService).addProduct(product.id); auth.getMe().subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...auth.user(), role: 'ADMIN_ROLE' } });
    await harness.fixture.whenStable(); expect(harness.routeNativeElement!.querySelector('.selection')).toBeNull(); expect(TestBed.inject(CartService).totalQuantity()).toBe(0);
  });
  it('adds through the client UI, merges lines and updates Header across navigation', async () => {
    const { harness, page } = await open(product, 'CLIENT_ROLE'); const header = TestBed.createComponent(Header); page.increaseQuantity(); expect(page.quantity()).toBe(2); expect(page.subtotalCents()).toBe(37800);
    (harness.routeNativeElement!.querySelector('.add-button') as HTMLButtonElement).click(); page.addToCart(); await harness.fixture.whenStable(); await header.whenStable(); expect(TestBed.inject(CartService).items()).toEqual([{ productId: product.id, quantity: 4 }]); expect(header.nativeElement.querySelector('.basket-count').textContent).toBe('4'); expect(page.feedback()).toContain('Producto agregado');
    await harness.navigateByUrl('/carrito'); finish(); await harness.fixture.whenStable(); expect(TestBed.inject(CartService).totalQuantity()).toBe(4);
  });
  it('keeps unavailable products readable but blocks quantities and addition', async () => {
    const { harness, page } = await open({ ...product, available: false }, 'CLIENT_ROLE'); expect(harness.routeNativeElement!.textContent).toContain('No disponible'); expect(page.canAdd()).toBe(false); page.increaseQuantity(); page.addToCart(); expect(page.quantity()).toBe(1); expect(TestBed.inject(CartService).items()).toEqual([]);
  });
  it('cancels earlier parameter requests and resets selection and feedback', async () => {
    const { harness, page } = await open(product, 'CLIENT_ROLE'); page.increaseQuantity(); page.addToCart();
    await harness.navigateByUrl('/producto/' + other.id, ProductDetailPage); const pending = http.expectOne(api + '/products/' + other.id);
    expect(await harness.navigateByUrl('/producto/' + notFeatured.id, ProductDetailPage)).toBe(page); expect(pending.cancelled).toBe(true); await Promise.resolve(); finish();
    http.expectOne(api + '/products/' + notFeatured.id).flush({ ok: true, product: notFeatured }); await harness.fixture.whenStable(); expect(page.productId()).toBe(notFeatured.id); expect(page.quantity()).toBe(1); expect(page.feedback()).toBe('');
  });
  for (const [id, status] of [['pizza-pepperoni', 'legacy'], ['no-existe', 'invalid']]) it('distinguishes identifier ' + id, async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/producto/' + id, ProductDetailPage); await harness.fixture.whenStable(); expect(page.detail().status).toBe(status); expect(harness.routeNativeElement!.querySelector('a[href="/menu"]')).toBeTruthy(); http.expectNone(() => true);
  });
  it('distinguishes 404 from temporary errors and permits explicit recovery', async () => {
    const { harness, page } = await open(); page.refresh(); http.expectOne(api + '/products/' + product.id).flush({}, { status: 503, statusText: 'Unavailable' }); await harness.fixture.whenStable(); expect(page.detail().status).toBe('error'); expect(page.canAdd()).toBe(false); expect(page.subtotalCents()).toBeNull();
    page.refresh(); http.expectOne(api + '/products/' + product.id).flush({}, { status: 404, statusText: 'Not Found' }); await harness.fixture.whenStable(); expect(page.detail().status).toBe('not-found'); expect(harness.routeNativeElement!.textContent).toContain('catálogo público'); expect(harness.routeNativeElement!.querySelector('.detail-card')).toBeNull();
    page.refresh(); http.expectOne(api + '/products/' + product.id).flush({ ok: true, product }); await harness.fixture.whenStable(); expect(page.product()?.id).toBe(product.id);
  });
  it('recalculates a confirmed price change and never adds automatically', async () => {
    const { harness, page } = await open(product, 'CLIENT_ROLE'); page.increaseQuantity(); page.refresh(); http.expectOne(api + '/products/' + product.id).flush({ ok: true, product: { ...product, price: .29 } }); await harness.fixture.whenStable(); expect(page.subtotalCents()).toBe(58); expect(page.feedback()).toContain('precio cambió'); expect(TestBed.inject(CartService).items()).toEqual([]);
  });
  it('rejects invalid quantities and aggregate rejection without announcing success', async () => {
    const { page } = await open(product, 'CLIENT_ROLE'); for (const quantity of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER]) { page.quantity.set(quantity); expect(page.subtotalCents()).toBeNull(); page.addToCart(); expect(TestBed.inject(CartService).items()).toEqual([]); }
    page.quantity.set(1); const cart = TestBed.inject(CartService); expect(cart.addProduct(product.id, Math.floor(Number.MAX_SAFE_INTEGER / 18900))).toBe(true); page.addToCart(); expect(page.feedback()).toContain('No se pudo agregar');
  });
  for (const source of ['/home', '/menu']) it('navigates from every card on ' + source + ' and returns to the menu', async () => {
    const harness = await RouterTestingHarness.create();
    for (const [index, current] of [product, other].entries()) {
      await harness.navigateByUrl(source); if (index === 0 || source === '/home') finish(); await harness.fixture.whenStable();
      (harness.routeNativeElement!.querySelector('a[href="/producto/' + current.id + '"]') as HTMLAnchorElement).click(); await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(api + '/products/' + current.id).flush({ ok: true, product: current }); await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe('/producto/' + current.id); expect(harness.routeNativeElement!.querySelector('.detail-card')).toBeTruthy();
      (harness.routeNativeElement!.querySelector('.back-link') as HTMLAnchorElement).click(); await new Promise(resolve => setTimeout(resolve, 0)); finish(); await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/menu');
    }
  });

});
