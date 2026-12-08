import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CategoryService } from './category.service';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';
import { Category, CreateCategoryRequest, UpdateCategoryRequest } from '../interfaces/category.interface';

describe('CategoryService', () => {
  let service: CategoryService, auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl, adminUrl = api + '/admin/categories';
  const category: Category = { id: '0123456789abcdef01234567', name: 'Pizzas', description: 'El centro', image: '/images/home/category-pizza.png', active: true };
  const user = { id: 'abcdef0123456789abcdef01', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const input = { name: 'Pizzas', description: 'El centro', image: category.image };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(CategoryService); auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());
  function login(token = 'demo', role = 'ADMIN_ROLE') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, user: { ...user, role }, token, expiresIn: 1800 });
  }
  it('uses public GET operations without credentials or query parameters', () => {
    login(); let result;
    service.getCategories().subscribe(value => result = value);
    const list = http.expectOne(api + '/categories'); expect(list.request.params.keys()).toEqual([]); expect(list.request.headers.has('Authorization')).toBe(false);
    list.flush({ ok: true, categories: [category] }); expect(result).toEqual({ ok: true, categories: [category] });
    service.getCategoryById(category.id).subscribe(); const one = http.expectOne(api + '/categories/' + category.id);
    expect(one.request.headers.has('Authorization')).toBe(false); one.flush({ ok: true, category });
  });
  for (const filter of [undefined, true, false]) it('uses HttpParams correctly for administrative filter ' + filter, () => {
    login(); service.getAdminCategories(filter).subscribe();
    const request = http.expectOne(req => req.url === adminUrl);
    expect(request.request.params.keys()).toEqual(filter === undefined ? [] : ['active']);
    expect(request.request.params.get('active')).toBe(filter === undefined ? null : String(filter));
    expect(request.request.headers.get('Authorization')).toBe('Bearer demo');
    request.flush({ ok: true, categories: [{ ...category, active: filter ?? true }] });
  });
  it('requests current administrative data by validated ID', () => {
    login(); service.getAdminCategoryById(category.id).subscribe();
    const request = http.expectOne(adminUrl + '/' + category.id); expect(request.request.method).toBe('GET');
    request.flush({ ok: true, category: { ...category, active: false } });
  });
  it('sends exact normalized POST bodies and keeps false as a boolean', () => {
    login(); let result;
    service.createCategory({ ...input, name: ' Pizzas ', description: ' El centro ', active: false }).subscribe(value => result = value);
    const request = http.expectOne(adminUrl); expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ ...input, active: false });
    request.flush({ ok: true, msg: 'Creada', category: { ...category, active: false } }); expect(result).toBeTruthy();
  });
  it('omits optional active on POST and accepts the server default', () => {
    login(); service.createCategory(input).subscribe(); const request = http.expectOne(adminUrl);
    expect(request.request.body).toEqual(input); request.flush({ ok: true, msg: 'Creada', category });
  });
  it('updates only the permitted changes without sending IDs', () => {
    login(); service.updateCategory(category.id, { description: ' Nueva ' }).subscribe();
    const request = http.expectOne(adminUrl + '/' + category.id); expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ description: 'Nueva' }); request.flush({ ok: true, msg: 'Actualizada', category: { ...category, description: 'Nueva' } });
  });
  it('deactivates with DELETE without a body and reactivates through PATCH', () => {
    login(); service.deactivateCategory(category.id).subscribe(); let request = http.expectOne(adminUrl + '/' + category.id);
    expect(request.request.method).toBe('DELETE'); expect(request.request.body).toBeNull();
    request.flush({ ok: true, msg: 'Desactivada', category: { ...category, active: false } });
    service.reactivateCategory(category.id).subscribe(); request = http.expectOne(adminUrl + '/' + category.id);
    expect(request.request.method).toBe('PATCH'); expect(request.request.body).toEqual({ active: true });
    request.flush({ ok: true, msg: 'Actualizada', category });
  });
  it('rejects malformed IDs in all individual operations before HTTP', () => {
    login();
    for (const id of ['pizza', '../auth/me', 'g'.repeat(24), 'a'.repeat(23), category.id + '?active=true']) {
      for (const operation of [service.getCategoryById(id), service.getAdminCategoryById(id), service.updateCategory(id, { active: true }), service.deactivateCategory(id), service.reactivateCategory(id)]) {
        let status; operation.subscribe({ error: error => status = error.status }); expect(status).toBe(400);
      }
    }
    http.expectNone(() => true);
  });
  it('validates types, fields, booleans, whitespace and image references', () => {
    login();
    for (const body of [{}, null, [], { ...input, id: category.id }, { ...input, name: ' ' }, { ...input, active: 'false' },
      { ...input, image: 'https://evil.example/a.png' }, { ...input, name: { $ne: null } }, { ...input, image: category.image + '?x' }]) {
      let status; service.createCategory(body as CreateCategoryRequest).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    for (const body of [{}, { _id: category.id }, { active: 'true' }, { description: [] }]) {
      let status; service.updateCategory(category.id, body as UpdateCategoryRequest).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    let status; service.getAdminCategories('true' as unknown as boolean).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    http.expectNone(() => true);
  });
  it('rejects malformed lists instead of falling back to local categories', () => {
    for (const body of [null, { ok: false, categories: [] }, { ok: true, categories: {} },
      { ok: true, categories: [{ ...category, id: 'pizza' }] }, { ok: true, categories: [{ ...category, active: 'true' }] },
      { ok: true, categories: [{ ...category, name: ' ' }] }, { ok: true, categories: [{ ...category, image: 'data:x' }] },
      { ok: true, categories: [{ ...category, __v: 0 }] }, { ok: true, categories: [category, category] },
      { ok: true, categories: [{ ...category, active: false }] }]) {
      let status; service.getCategories().subscribe({ error: error => status = error.status });
      http.expectOne(api + '/categories').flush(body); expect(status).toBe(502);
    }
  });
  it('validates identity, operation state and mutation confirmation', () => {
    login();
    for (const body of [{ ok: true, category }, { ok: true, msg: '', category }, { ok: false, msg: 'Error', category },
      { ok: true, msg: 'Ok', category: { ...category, active: false } }]) {
      let status; service.reactivateCategory(category.id).subscribe({ error: error => status = error.status });
      http.expectOne(adminUrl + '/' + category.id).flush(body); expect(status).toBe(502);
    }
    let status; service.getAdminCategoryById(category.id).subscribe({ error: error => status = error.status });
    http.expectOne(adminUrl + '/' + category.id).flush({ ok: true, category: { ...category, id: 'b'.repeat(24) } }); expect(status).toBe(502);
  });
  it('does not retry failed writes and keeps the session for non-401 errors', () => {
    login();
    for (const status of [400, 403, 409, 413, 500, 503]) {
      service.createCategory(input).subscribe({ error: () => {} }); http.expectOne(adminUrl).flush({}, { status, statusText: 'Error' });
      expect(auth.user()).not.toBeNull(); http.expectNone(adminUrl);
    }
  });
  it('shares a write lock and releases it after cancellation', () => {
    login(); const subscription = service.createCategory(input).subscribe(); const pending = http.expectOne(adminUrl);
    let status; service.reactivateCategory(category.id).subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    subscription.unsubscribe(); expect(pending.cancelled).toBe(true);
    service.createCategory(input).subscribe(); http.expectOne(adminUrl).flush({ ok: true, msg: 'Creada', category });
  });
  it('old completions and finalizers cannot affect a newer session or its write lock', () => {
    login(); let emitted = false;
    service.createCategory(input).subscribe(() => emitted = true); const old = http.expectOne(adminUrl);
    login('new'); service.createCategory(input).subscribe(); const current = http.expectOne(adminUrl);
    old.flush({ ok: true, msg: 'Creada', category }); expect(emitted).toBe(false);
    let status; service.reactivateCategory(category.id).subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    current.flush({ ok: true, msg: 'Creada', category }); expect(auth.authenticationSnapshot()!.token).toBe('new');
  });
  it('requires a live administrative session without creating another authentication state', () => {
    let status; service.getAdminCategories().subscribe({ error: error => status = error.status }); expect(status).toBe(401);
    login('client', 'CLIENT_ROLE'); service.getAdminCategories().subscribe({ error: error => status = error.status }); expect(status).toBe(403); http.expectNone(adminUrl);
  });
});

describe('Construcción pública de CategoryService', () => {
  it('never resolves AuthService for public transport', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting(),
      { provide: AuthService, useFactory: () => { throw new Error('No se necesita autenticación para consultar el catálogo público'); } }] });
    const http = TestBed.inject(HttpTestingController), service = TestBed.inject(CategoryService);
    service.getCategories().subscribe(); const request = http.expectOne(environment.apiUrl + '/categories');
    expect(request.request.headers.has('Authorization')).toBe(false); request.flush({ ok: true, categories: [] }); http.verify();
  });
});
