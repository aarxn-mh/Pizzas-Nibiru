import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ProductService } from './product';
import { AuthService } from './auth.service';
import { CartService } from './cart';
import { ProductApiService } from './product-api.service';
import { CategoryService } from './category.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';
import { Product, ProductDetailState } from '../interfaces/product.interface';

export const category = { id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true };
export const product: Product = { id: '1'.repeat(24), name: 'Pizza', description: 'Prueba', price: .29, image: category.image, categoryId: category.id, active: true, available: true, featured: true };
describe('ProductService público reactivo', () => {
  let service: ProductService, http: HttpTestingController;
  const api = environment.apiUrl;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(ProductService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function finish(products: readonly Product[] = [product]) {
    http.expectOne(api + '/categories').flush({ ok: true, categories: [category] });
    http.expectOne(api + '/products').flush({ ok: true, products });
  }
  async function detail(id = product.id) {
    let result: ProductDetailState | undefined;
    const sub = service.loadProductDetail(id).subscribe(value => result = value);
    await Promise.resolve();
    return { sub, value: () => result };
  }
  it('constructs the real DI graph in either direction without requests or a circular dependency', () => {
    expect(TestBed.inject(AuthService)).toBeTruthy(); expect(TestBed.inject(CartService)).toBeTruthy();
    expect(TestBed.inject(ProductApiService)).toBeTruthy(); expect(TestBed.inject(CategoryService)).toBeTruthy(); http.expectNone(() => true);
  });
  it('shares the pending pair, publishes atomically and keeps immutable confirmed data', () => {
    let emissions = 0; service.refresh().subscribe(() => emissions++); service.refresh().subscribe(() => emissions++);
    const categories = http.expectOne(api + '/categories'); expect(categories.request.headers.has('Authorization')).toBe(false); categories.flush({ ok: true, categories: [category] });
    expect(service.categories()).toEqual([]); expect(service.loading()).toBe(true);
    http.expectOne(api + '/products').flush({ ok: true, products: [product] });
    expect(emissions).toBe(2); expect(service.getProductById(product.id)).toEqual(product); expect(Object.isFrozen(service.state().snapshot)).toBe(true); expect(service.verified()).toBe(true);
  });
  it('retains unavailable featured products and confirms an empty catalog', () => {
    service.refresh().subscribe(); finish([{ ...product, available: false }]); expect(service.featuredProducts()[0]!.available).toBe(false);
    service.refresh().subscribe(); http.expectOne(api + '/categories').flush({ ok: true, categories: [] }); http.expectOne(api + '/products').flush({ ok: true, products: [] }); expect(service.products()).toEqual([]); expect(service.verified()).toBe(true);
  });
  it('preserves the complete previous snapshot after a partial HTTP failure', () => {
    service.refresh().subscribe(); finish(); const original = service.state().snapshot;
    service.refresh().subscribe({ error: () => {} }); http.expectOne(api + '/categories').flush({ ok: true, categories: [] }); http.expectOne(api + '/products').error(new ProgressEvent('error'));
    expect(service.state().snapshot).toBe(original); expect(service.verified()).toBe(false); expect(service.error()).toBeTruthy();
    service.refresh().subscribe(); finish(); expect(service.verified()).toBe(true);
  });
  it('does not publish an obviously incoherent pair or retry automatically', () => {
    service.refresh().subscribe({ error: () => {} }); http.expectOne(api + '/categories').flush({ ok: true, categories: [] }); http.expectOne(api + '/products').flush({ ok: true, products: [product] });
    expect(service.hasSnapshot()).toBe(false); expect(service.state().phase).toBe('error'); http.expectNone(() => true);
  });
  it('invalidation cancels the old pair and its finalizer cannot clear a new operation', () => {
    service.refresh().subscribe(); const oldCategories = http.expectOne(api + '/categories'), oldProducts = http.expectOne(api + '/products');
    service.invalidate(true); expect(oldCategories.cancelled).toBe(true); expect(oldProducts.cancelled).toBe(true); expect(service.updating()).toBe(false);
    service.refresh().subscribe(); service.refresh().subscribe(); finish(); expect(service.verified()).toBe(true);
  });
  it('keeps an owned shared request alive until completion when its consumer leaves', () => {
    const sub = service.refresh().subscribe(); const categoryRequest = http.expectOne(api + '/categories'), request = http.expectOne(api + '/products'); sub.unsubscribe();
    expect(request.cancelled).toBe(false); categoryRequest.flush({ ok: true, categories: [category] }); request.flush({ ok: true, products: [product] }); expect(service.verified()).toBe(true);
  });
  it('does not load or translate invalid and legacy IDs', async () => {
    for (const [id, status] of [['pizza-pepperoni', 'legacy'], ['../x', 'invalid'], ['g'.repeat(24), 'invalid']]) { const current = await detail(id); expect(current.value()?.status).toBe(status); current.sub.unsubscribe(); }
    http.expectNone(() => true);
  });
  it('merges individual confirmation into the canonical record without refreshing the complete confirmation time', async () => {
    service.refresh().subscribe(); finish(); const time = service.confirmedAt(); const current = await detail(); expect(service.verified()).toBe(false);
    http.expectOne(api + '/products/' + product.id).flush({ ok: true, product: { ...product, price: .01 } });
    expect(current.value()?.status).toBe('ready'); expect(service.getProductById(product.id)?.price).toBe(.01); expect(service.confirmedAt()).toBe(time); expect(service.verified()).toBe(true); current.sub.unsubscribe();
  });
  it('shares individual requests and cancels them when no consumers remain', async () => {
    service.refresh().subscribe(); finish(); const a = await detail(); const b = await detail();
    const request = http.expectOne(api + '/products/' + product.id); a.sub.unsubscribe(); expect(request.cancelled).toBe(false); b.sub.unsubscribe(); expect(request.cancelled).toBe(true); expect(service.updating()).toBe(false);
  });
  it('a current 404 removes purchase eligibility but preserves minimal historical presentation', async () => {
    service.refresh().subscribe(); finish(); const current = await detail(); http.expectOne(api + '/products/' + product.id).flush({}, { status: 404, statusText: 'Not Found' });
    expect(current.value()?.status).toBe('not-found'); expect(service.getProductById(product.id)).toBeUndefined(); expect(service.getHistoricalProduct(product.id)).toEqual({ name: product.name, image: product.image }); expect(service.verified()).toBe(true); current.sub.unsubscribe();
  });
  it('an individual error preserves display but not purchase eligibility', async () => {
    service.refresh().subscribe(); finish(); const current = await detail(); http.expectOne(api + '/products/' + product.id).flush({}, { status: 503, statusText: 'Unavailable' });
    expect(current.value()?.status).toBe('error'); expect(service.getProductById(product.id)).toEqual(product); expect(service.verified()).toBe(false); expect(service.error()).toBeTruthy(); current.sub.unsubscribe();
  });
  it('a full refresh cancels an older individual request before it can restore an old price', async () => {
    service.refresh().subscribe(); finish(); const current = await detail(); const old = http.expectOne(api + '/products/' + product.id);
    service.refresh().subscribe(); expect(old.cancelled).toBe(true); await Promise.resolve(); finish([{ ...product, price: .01 }]);
    http.expectOne(api + '/products/' + product.id).flush({ ok: true, product: { ...product, price: .01 } }); expect(current.value()?.status).toBe('ready'); expect(service.getProductById(product.id)?.price).toBe(.01); current.sub.unsubscribe();
  });
  it('bounds category relationship recovery and never publishes an unknown relationship', async () => {
    service.refresh().subscribe(); finish(); const current = await detail(); const unknown = { ...product, categoryId: '3'.repeat(24) };
    http.expectOne(api + '/products/' + product.id).flush({ ok: true, product: unknown }); await Promise.resolve(); finish();
    http.expectOne(api + '/products/' + product.id).flush({ ok: true, product: unknown }); await Promise.resolve();
    expect(current.value()?.status).toBe('error'); expect(service.getProductById(product.id)?.categoryId).toBe(category.id); http.expectNone(() => true); current.sub.unsubscribe();
  });
});

describe('Inicializar primero AuthService', () => {
  it('constructs Auth -> Cart -> Product -> public transports with no circular dependency and no HTTP', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    expect(TestBed.inject(AuthService)).toBeTruthy(); expect(TestBed.inject(CartService)).toBeTruthy(); expect(TestBed.inject(ProductService).state().phase).toBe('idle'); TestBed.inject(HttpTestingController).expectNone(() => true);
  });
});
