import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ProductApiService } from './product-api.service';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';
import { CreateProductRequest, Product, ProductFilters, PRODUCT_IMAGE_OPTIONS, UpdateProductRequest } from '../interfaces/product.interface';
import { parseProductPrice, validProductPrice } from '../validators/product.validators';

describe('ProductApiService', () => {
  let service: ProductApiService, auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl, url = api + '/admin/products';
  const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const product: Product = { id: '1'.repeat(24), name: 'Pizza', description: 'Descripción', price: 189.5,
    image: PRODUCT_IMAGE_OPTIONS[0].value, categoryId: '2'.repeat(24), active: true, available: true, featured: false };
  const input: CreateProductRequest = { name: product.name, description: product.description, price: product.price, image: product.image, categoryId: product.categoryId };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(ProductApiService); auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function login(token = 'demo', role = 'ADMIN_ROLE') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, user: { ...user, role }, token, expiresIn: 1800 });
  }
  it('uses public URLs without authentication, preserves unavailable items and category filtering', () => {
    login(); let result: readonly Product[] = [];
    service.getProducts(product.categoryId).subscribe(value => result = value.products);
    const list = http.expectOne(api + '/products?category=' + product.categoryId);
    expect(list.request.headers.has('Authorization')).toBe(false);
    list.flush({ ok: true, products: [{ ...product, available: false }] }); expect(result[0]!.available).toBe(false);
    service.getProductById(product.id).subscribe();
    const item = http.expectOne(api + '/products/' + product.id); expect(item.request.headers.has('Authorization')).toBe(false); item.flush({ ok: true, product });
  });
  it('combines all administrative filters including false without sorting the response', () => {
    login(); let result: readonly Product[] = [];
    service.getAdminProducts({ category: product.categoryId, active: false, available: false }).subscribe(value => result = value.products);
    const request = http.expectOne(req => req.url === url);
    expect(request.request.params.keys()).toEqual(['category', 'active', 'available']); expect(request.request.params.get('active')).toBe('false');
    expect(request.request.params.get('available')).toBe('false'); expect(request.request.headers.get('Authorization')).toBe('Bearer demo');
    const first = { ...product, name: 'Z', active: false, available: false }, second = { ...first, id: '3'.repeat(24), name: 'A' };
    request.flush({ ok: true, products: [first, second] }); expect(result.map(item => item.name)).toEqual(['Z', 'A']); expect(Object.isFrozen(result)).toBe(true);
  });
  it('constructs POST explicitly, trims text, omits absent booleans and accepts repeated names', () => {
    login();
    for (let i = 0; i < 2; i++) {
      service.createProduct({ ...input, name: ' Pizza ', description: ' Descripción ' }).subscribe();
      const request = http.expectOne(url); expect(request.request.method).toBe('POST'); expect(request.request.body).toEqual(input);
      request.flush({ ok: true, msg: 'Creado', product: { ...product, id: String(i + 1).repeat(24) } });
    }
  });
  it('reads administrative detail and uses PATCH for independent states and reactivation, DELETE without body', () => {
    login(); service.getAdminProductById(product.id).subscribe(); http.expectOne(url + '/' + product.id).flush({ ok: true, product });
    for (const changes of [{ active: true }, { available: false }, { featured: true }]) {
      service.updateProduct(product.id, changes).subscribe(); const request = http.expectOne(url + '/' + product.id);
      expect(request.request.method).toBe('PATCH'); expect(request.request.body).toEqual(changes); request.flush({ ok: true, msg: 'Ok', product: { ...product, ...changes } });
    }
    service.reactivateProduct(product.id).subscribe(); const patch = http.expectOne(url + '/' + product.id); expect(patch.request.body).toEqual({ active: true }); patch.flush({ ok: true, msg: 'Ok', product });
    service.deactivateProduct(product.id).subscribe(); const del = http.expectOne(url + '/' + product.id); expect(del.request.method).toBe('DELETE'); expect(del.request.body).toBeNull(); del.flush({ ok: true, msg: 'Ok', product: { ...product, active: false } });
  });
  for (const price of [0.01, 0.29, 189, 189.5, 1e2, (Number.MAX_SAFE_INTEGER - 1) / 100]) it('accepts contract price ' + price, () => {
    login(); expect(validProductPrice(price)).toBe(true); service.updateProduct(product.id, { price }).subscribe();
    const request = http.expectOne(url + '/' + product.id); expect(request.request.body).toEqual({ price }); request.flush({ ok: true, msg: 'Ok', product: { ...product, price } });
  });
  for (const price of [0, -1, NaN, Infinity, -Infinity, 1.005, 0.1 + 0.2, Number.MAX_VALUE, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, '0.29', null]) it('rejects invalid price ' + String(price), () => {
    login(); let status; service.updateProduct(product.id, { price } as UpdateProductRequest).subscribe({ error: error => status = error.status }); expect(status).toBe(400); http.expectNone(() => true);
  });
  for (const [text, expected] of [['0.29', .29], ['0.01', .01], [' 189.5000 ', 189.5], ['1.005', null], ['90071992547409.9001', null], ['90071992547409.91', null], ['0', null], ['1e2', null], ['1,50', null], ['', null], ['NaN', null], ['1.', null]] as const) it('validates original control text ' + text, () => expect(parseProductPrice(text)).toBe(expected));
  for (const id of ['pizza', 'g'.repeat(24), 'a'.repeat(23), '../auth/me', 'a'.repeat(24) + '?active=true']) it('rejects malformed individual ID ' + id, () => {
    login(); for (const operation of [service.getProductById(id), service.getAdminProductById(id), service.updateProduct(id, { active: true }), service.deactivateProduct(id), service.reactivateProduct(id)]) {
      let status; operation.subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    } http.expectNone(() => true);
  });
  for (const body of [{}, { name: ' ' }, { priceCents: 29 }, { id: 'x' }, { _id: 'x' }, { __v: 0 }, { category: 'x' }, { categoryId: 'pizza' }, { image: '/images/home/category-soups.png' }, { active: 'false' }, { available: 0 }, { featured: null }, { name: undefined }, { $set: { active: true } }]) it('rejects invalid PATCH ' + JSON.stringify(body), () => {
    login(); let status; service.updateProduct(product.id, body as UpdateProductRequest).subscribe({ error: error => status = error.status }); expect(status).toBe(400); http.expectNone(() => true);
  });
  it('requires all five creation fields and rejects public and administrative invalid filters before HTTP', () => {
    login();
    for (const field of Object.keys(input)) {
      const body = { ...input }; delete body[field as keyof CreateProductRequest]; let status;
      service.createProduct(body).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    for (const filters of [{ category: 'pizza' }, { active: 'false' }, { available: 0 }, { category: undefined }, { featured: true }, null]) {
      let status; service.getAdminProducts(filters as ProductFilters).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    let status; service.getProducts('pizza').subscribe({ error: error => status = error.status }); expect(status).toBe(400); http.expectNone(() => true);
  });
  for (const changes of [{ id: 'pizza' }, { categoryId: 'pizza' }, { price: 0 }, { price: 1.005 }, { active: 'true' }, { available: 1 }, { featured: null }, { image: 'https://example.com' }, { name: ' ' }, { description: '' }, { priceCents: 29 }]) it('rejects malformed response ' + JSON.stringify(changes), () => {
    let status; service.getProducts().subscribe({ error: error => status = error.status }); http.expectOne(api + '/products').flush({ ok: true, products: [{ ...product, ...changes }] }); expect(status).toBe(502);
  });
  it('rejects invalid wrappers, duplicates, mismatched IDs, filters and mutation confirmations', () => {
    login();
    for (const body of [null, { ok: false, products: [] }, { ok: true, products: {} }, { ok: true, products: [product, product] }, { ok: true, products: [{ ...product, active: false }] }]) {
      let status; service.getProducts().subscribe({ error: error => status = error.status }); http.expectOne(api + '/products').flush(body); expect(status).toBe(502);
    }
    let status; service.getAdminProducts({ available: false }).subscribe({ error: error => status = error.status }); http.expectOne(url + '?available=false').flush({ ok: true, products: [product] }); expect(status).toBe(502);
    service.getAdminProductById(product.id).subscribe({ error: error => status = error.status }); http.expectOne(url + '/' + product.id).flush({ ok: true, product: { ...product, id: '3'.repeat(24) } }); expect(status).toBe(502);
    for (const body of [{ ok: true, product }, { ok: true, msg: '', product }, { ok: true, msg: 'Ok', product: { ...product, active: false } }]) {
      status = undefined; service.reactivateProduct(product.id).subscribe({ error: error => status = error.status }); http.expectOne(url + '/' + product.id).flush(body); expect(status).toBe(502);
    }
  });
  it('requires current administrative access', () => {
    let status; service.getAdminProducts().subscribe({ error: error => status = error.status }); expect(status).toBe(401);
    login('client', 'CLIENT_ROLE'); service.getAdminProducts().subscribe({ error: error => status = error.status }); expect(status).toBe(403); http.expectNone(url);
  });
  it('serializes writes and releases the owner lock on cancellation and errors', () => {
    login(); const sub = service.createProduct(input).subscribe(); const pending = http.expectOne(url);
    let status; service.reactivateProduct(product.id).subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    sub.unsubscribe(); expect(pending.cancelled).toBe(true);
    service.createProduct(input).subscribe({ error: () => {} }); http.expectOne(url).flush({}, { status: 409, statusText: 'Conflict' });
    service.createProduct(input).subscribe(); http.expectOne(url).flush({ ok: true, msg: 'Ok', product });
  });
  it('ignores prior-session success and its finalizer cannot release the current write lock', () => {
    login(); let emitted = false; service.createProduct(input).subscribe(() => emitted = true); const old = http.expectOne(url);
    login('new'); service.createProduct(input).subscribe(); const current = http.expectOne(url);
    old.flush({ ok: true, msg: 'Ok', product }); expect(emitted).toBe(false);
    let status; service.reactivateProduct(product.id).subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    current.flush({ ok: true, msg: 'Ok', product }); expect(auth.authenticationSnapshot()!.token).toBe('new');
  });
  it('ignores stale errors and cancellation cancels the underlying read', () => {
    login(); let errorSeen = false; service.getAdminProducts().subscribe({ error: () => errorSeen = true }); const old = http.expectOne(url);
    login('new'); old.flush({}, { status: 401, statusText: 'Unauthorized' }); expect(errorSeen).toBe(false); expect(auth.authenticationSnapshot()!.token).toBe('new');
    const sub = service.getAdminProducts().subscribe(); const pending = http.expectOne(url); sub.unsubscribe(); expect(pending.cancelled).toBe(true);
  });
  for (const status of [400, 403, 404, 409, 413, 500, 503]) it('does not retry write status ' + status + ' or logout', () => {
    login(); service.createProduct(input).subscribe({ error: () => {} }); http.expectOne(url).flush({}, { status, statusText: 'Error' }); expect(auth.user()).not.toBeNull(); http.expectNone(url);
  });
  it('invalidates a current 401 session through the existing interceptor', () => {
    login(); service.getAdminProducts().subscribe({ error: (error: HttpErrorResponse) => expect(error.status).toBe(401) });
    http.expectOne(url).flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.user()).toBeNull();
  });
});

describe('Construcción pública de ProductApiService', () => {
  it('never resolves AuthService for public transport', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(),
      { provide: AuthService, useFactory: () => { throw new Error('No se necesita autenticación para consultar el catálogo público'); } }] });
    const http = TestBed.inject(HttpTestingController), service = TestBed.inject(ProductApiService);
    service.getProducts().subscribe(); const request = http.expectOne(environment.apiUrl + '/products');
    expect(request.request.headers.has('Authorization')).toBe(false); request.flush({ ok: true, products: [] }); http.verify();
  });
});
