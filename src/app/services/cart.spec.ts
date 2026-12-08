import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { CartService } from './cart';
import { ProductService } from './product';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { Product } from '../interfaces/product.interface';
import { environment } from '../../environments/environment';
import { productPriceToCents, safeMoneyCents } from '../validators/product.validators';

describe('CartService con catálogo HTTP', () => {
  let cart: CartService, catalog: ProductService, auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl, id = '1'.repeat(24), secondId = '3'.repeat(24);
  const category = { id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true };
  const product: Product = { id, name: 'Pizza', description: 'Prueba', price: 189, image: category.image, categoryId: category.id, active: true, available: true, featured: true };
  const second: Product = { ...product, id: secondId, name: 'Pasta', price: 129 };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    cart = TestBed.inject(CartService); catalog = TestBed.inject(ProductService); auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); vi.restoreAllMocks(); });
  function login(role = 'CLIENT_ROLE', userId = 'client') {
    auth.login({ email: 'a@example.com', password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800,
      user: { id: userId, firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role } });
  }
  function finish(products: readonly Product[] = [product, second]) {
    http.expectOne(api + '/categories').flush({ ok: true, categories: [category] }); http.expectOne(api + '/products').flush({ ok: true, products });
  }
  function ready(products?: readonly Product[]) { catalog.refresh().subscribe(); finish(products); login(); }
  it('starts empty without constructing authentication eagerly or issuing HTTP', () => { expect(cart.items()).toEqual([]); expect(cart.lines()).toEqual([]); expect(cart.subtotal()).toBe(0); expect(cart.totalQuantity()).toBe(0); expect('set' in cart.items).toBe(false); http.expectNone(() => true); });
  it('adds, merges, updates immutably and derives the canonical product', () => {
    ready(); cart.addProduct(id, 2); const original = cart.items(); cart.addProduct(id); cart.addProduct(secondId, 2);
    expect(cart.items()).toEqual([{ productId: id, quantity: 3 }, { productId: secondId, quantity: 2 }]); expect(original[0]!.quantity).toBe(2);
    expect(cart.subtotalCents()).toBe(82500); expect(cart.totalQuantity()).toBe(5); expect(cart.lines()[0]!.product).toBe(catalog.getProductById(id));
    cart.increaseQuantity(id); cart.decreaseQuantity(id); expect(cart.items()[0]!.quantity).toBe(3);
  });
  it('allows visitors and clients, rejects administrators and clears an expired session before a new guest action', () => {
    catalog.refresh().subscribe(); finish(); expect(cart.addProduct(id, 2)).toBe(true); expect(cart.increaseQuantity(id)).toBe(true); expect(cart.decreaseQuantity(id)).toBe(true); login('ADMIN_ROLE'); expect(cart.addProduct(id)).toBe(false);
    login(); cart.addProduct(id); login('ADMIN_ROLE'); expect(cart.increaseQuantity(id)).toBe(false); cart.decreaseQuantity(id); cart.removeProduct(id); cart.clear(); expect(cart.totalQuantity()).toBe(0);
    login(); cart.addProduct(id); vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1); expect(cart.addProduct(id)).toBe(true); expect(cart.items()).toEqual([{ productId: id, quantity: 1 }]); expect(auth.isAuthenticated()).toBe(false);
  });
  it('decreases without going below one, removes, clears and rejects unknown IDs', () => {
    ready(); expect(cart.addProduct('pizza-pepperoni')).toBe(false); cart.addProduct(id, 2); cart.addProduct(secondId);
    expect(cart.decreaseQuantity(id)).toBe(true); expect(cart.decreaseQuantity(id)).toBe(false); expect(cart.increaseQuantity('missing')).toBe(false);
    cart.removeProduct(id); expect(cart.items()).toEqual([{ productId: secondId, quantity: 1 }]); cart.clear(); expect(cart.subtotal()).toBe(0);
  });
  it('rejects invalid quantities, unsafe products and aggregate quantity overflow', () => {
    ready([{ ...product, price: .01 }, { ...second, price: .01 }]);
    for (const quantity of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(cart.addProduct(id, quantity)).toBe(false);
    expect(cart.addProduct(id, Number.MAX_SAFE_INTEGER - 1)).toBe(true); expect(cart.addProduct(secondId, 2)).toBe(false);
    expect(cart.totalQuantity()).toBe(Number.MAX_SAFE_INTEGER - 1); expect(cart.increaseQuantity(id)).toBe(false);
  });
  it('keeps unavailable and hidden lines, excludes their amounts and permits reducing or removing', () => {
    ready(); cart.addProduct(id, 2); cart.addProduct(secondId); cart.refreshProducts().subscribe(); finish([{ ...product, available: false }]);
    expect(cart.lines().map(line => line.issue)).toEqual(['unavailable', 'missing']); expect(cart.subtotal()).toBe(0); expect(cart.totalQuantity()).toBe(3); expect(cart.issueCount()).toBe(2);
    expect(cart.lines()[1]!.display?.name).toBe(second.name); expect(cart.lines()[1]!.unitPriceCents).toBeNull(); expect(cart.increaseQuantity(id)).toBe(false); cart.decreaseQuantity(id); cart.removeProduct(secondId); expect(cart.items().length).toBe(1);
  });
  it('retains quantities and null valuation during refresh, failure and administrative invalidation, then recovers', () => {
    ready(); cart.addProduct(id, 2); cart.refreshProducts().subscribe({ error: () => {} }); expect(cart.subtotal()).toBeNull(); expect(cart.addProduct(secondId)).toBe(false); expect(cart.lines()[0]!.issue).toBe('pending');
    http.expectOne(api + '/categories').flush({ ok: true, categories: [category] }); http.expectOne(api + '/products').error(new ProgressEvent('error'));
    expect(cart.items()[0]!.quantity).toBe(2); expect(cart.subtotal()).toBeNull(); cart.decreaseQuantity(id); expect(cart.items()[0]!.quantity).toBe(1);
    cart.refreshProducts().subscribe(); finish([{ ...product, price: .29 }]); expect(cart.subtotal()).toBe(.29); catalog.invalidate(); expect(cart.subtotal()).toBeNull(); cart.clear(); expect(cart.subtotal()).toBe(0);
  });
  it('updates exact decimal prices automatically after HTTP confirmation without cloning items', () => {
    ready([{ ...product, price: .1 }, { ...second, price: .2 }]); cart.addProduct(id, 3); cart.addProduct(secondId); const items = cart.items(); expect(cart.subtotalCents()).toBe(50);
    cart.refreshProducts().subscribe(); finish([{ ...product, price: .15 }, { ...second, price: .2 }]); expect(cart.items()).toBe(items); expect(cart.subtotalCents()).toBe(65);
  });
  it('retains a line when a later price makes multiplication or MXN representation unreliable', () => {
    ready([{ ...product, price: .01 }]); expect(cart.addProduct(id, 100)).toBe(true);
    cart.refreshProducts().subscribe(); finish([{ ...product, price: (Number.MAX_SAFE_INTEGER - 1) / 100 }]);
    expect(cart.lines()[0]!.issue).toBe('money'); expect(cart.subtotalCents()).toBeNull(); expect(cart.increaseQuantity(id)).toBe(false); expect(cart.items()[0]!.quantity).toBe(100);
    for (let i = 0; i < 99; i++) cart.decreaseQuantity(id); expect(cart.subtotalCents()).toBe(Number.MAX_SAFE_INTEGER - 1);
  });
  it('detects sum overflow after prices change even when each line individually fits', () => {
    ready([{ ...product, price: .01 }, { ...second, price: .01 }]); cart.addProduct(id); cart.addProduct(secondId);
    cart.refreshProducts().subscribe(); finish([{ ...product, price: (Number.MAX_SAFE_INTEGER - 1) / 100 }, { ...second, price: .02 }]);
    expect(cart.lines().every(line => line.issue === null)).toBe(true); expect(cart.subtotal()).toBeNull(); expect(cart.addProduct(id)).toBe(false);
  });
  it('individual 404 removes eligibility and a late catalog response cannot restore a logged-out cart', async () => {
    ready(); cart.addProduct(id); const detail = catalog.loadProductDetail(id).subscribe(); await Promise.resolve(); http.expectOne(api + '/products/' + id).flush({}, { status: 404, statusText: 'Not Found' }); expect(cart.lines()[0]!.issue).toBe('missing'); detail.unsubscribe();
    catalog.refresh().subscribe(); auth.logout(); finish(); expect(cart.items()).toEqual([]); expect(cart.totalQuantity()).toBe(0);
  });
  it('checks cents and MXN round trips rather than silently rounding', () => {
    expect(productPriceToCents(.29)).toBe(29); expect(productPriceToCents(.01)).toBe(1); expect(productPriceToCents(1.005)).toBeNull();
    expect(safeMoneyCents(BigInt(Number.MAX_SAFE_INTEGER))).toBeNull(); expect(safeMoneyCents(BigInt(Number.MAX_SAFE_INTEGER - 1))).toBe(Number.MAX_SAFE_INTEGER - 1); expect(safeMoneyCents(0n)).toBe(0);
  });
  it('only continues with a nonempty, verified, positive cart without incidents', () => {
    catalog.refresh().subscribe(); finish(); expect(cart.canContinue()).toBe(false);
    cart.addProduct(id, 2); expect(cart.canContinue()).toBe(true);
    cart.refreshProducts().subscribe(); expect(cart.canContinue()).toBe(false); finish([{ ...product, available: false }]);
    expect(cart.subtotal()).toBe(0); expect(cart.canContinue()).toBe(false);
    cart.refreshProducts().subscribe(); finish(); expect(cart.canContinue()).toBe(true);
    login('ADMIN_ROLE'); expect(cart.canContinue()).toBe(false);
  });
  it('rejects an unexpected authenticated context without adding or increasing', () => {
    ready(); cart.addProduct(id, 2);
    vi.spyOn(auth, 'authenticationSnapshot').mockReturnValue(null);
    expect(cart.addProduct(id)).toBe(false); expect(cart.increaseQuantity(id)).toBe(false); expect(cart.totalQuantity()).toBe(2);
  });
});
