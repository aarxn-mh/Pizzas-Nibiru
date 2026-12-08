import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { AdminCategoriesPage } from './admin-categories-page';
import { ProductService } from '../../services/product';
import { AuthService } from '../../services/auth.service';
import { Header } from '../../components/header/header';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { routes } from '../../app.routes';
import { Category, CATEGORY_IMAGE_OPTIONS } from '../../interfaces/category.interface';

describe('AdminCategoriesPage', () => {
  let fixture: ComponentFixture<AdminCategoriesPage>, page: AdminCategoriesPage, http: HttpTestingController, auth: AuthService;
  const api = environment.apiUrl, url = api + '/admin/categories';
  const user = { id: 'abcdef0123456789abcdef01', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const category: Category = { id: '0123456789abcdef01234567', name: 'Pizzas', description: 'El centro', image: CATEGORY_IMAGE_OPTIONS[3].value, active: true };
  const data = { name: category.name, description: category.description, image: category.image, active: true };
  function login(token = 'demo') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, user, token, expiresIn: 1800 });
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminCategoriesPage], providers: [provideRouter(routes),
      provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login();
    fixture = TestBed.createComponent(AdminCategoriesPage); page = fixture.componentInstance;
  });
  afterEach(() => { fixture.destroy(); http.verify(); vi.restoreAllMocks(); vi.useRealTimers(); });
  const list = () => http.expectOne(request => request.url === url && request.method === 'GET');
  async function ready(categories: readonly Category[] = [category]) {
    list().flush({ ok: true, categories }); await fixture.whenStable();
  }
  function createForm() { page.create(); page.form.setValue(data); }
  it('loads real data once with safe fields and no fictitious fallback', async () => {
    expect(page.loading()).toBe(true); const old = list(); page.refresh(); expect(old.cancelled).toBe(true); const request = list();
    request.flush({ ok: true, categories: [category] }); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Administración de categorías');
    expect(fixture.nativeElement.querySelector('.category-row').textContent).toContain('Pizzas');
    expect(fixture.nativeElement.textContent).not.toContain(category.id); expect(page.loadedCount()).toBe(1);
  });
  it('renders loading, an empty list and all filter buttons accessibly', async () => {
    fixture.detectChanges(); expect(fixture.nativeElement.querySelector('.list-loading').getAttribute('role')).toBe('status');
    await ready([]); expect(fixture.nativeElement.querySelector('.empty').textContent).toContain('No hay categorías');
    expect(fixture.nativeElement.querySelectorAll('.filters button').length).toBe(3);
  });
  it('rapid filter changes cancel older responses and preserve server ordering', async () => {
    await ready(); page.selectFilter('active'); const old = list(); expect(old.request.params.get('active')).toBe('true');
    page.selectFilter('inactive'); expect(old.cancelled).toBe(true); const current = list();
    expect(current.request.params.get('active')).toBe('false'); current.flush({ ok: true, categories: [{ ...category, active: false }] });
    await fixture.whenStable(); expect(page.categories()[0]!.active).toBe(false); expect(page.loadedCount()).toBe(1);
    expect(fixture.nativeElement.querySelector('.count').textContent).toContain('en este listado');
  });
  it('validates required fields, focuses errors and offers only the six images', async () => {
    await ready(); page.create(); page.form.patchValue({ name: ' ', description: ' ' }); page.save(); await fixture.whenStable();
    expect(page.form.touched).toBe(true); expect(fixture.nativeElement.querySelectorAll('.field-error').length).toBe(2);
    expect(document.activeElement?.id).toBe('category-name'); expect(fixture.nativeElement.querySelectorAll('.image-option').length).toBe(6);
    expect(page.form.controls.active.value).toBe(true); http.expectNone(url);
  });
  it('previews the selected image and refuses arbitrary references', async () => {
    await ready(); page.create(); await fixture.whenStable();
    const radio = fixture.nativeElement.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement;
    radio.click(); await fixture.whenStable(); expect(page.form.controls.image.value).toBe(CATEGORY_IMAGE_OPTIONS[0].value);
    expect(fixture.nativeElement.querySelector('.preview').getAttribute('src')).toBe(CATEGORY_IMAGE_OPTIONS[0].value);
    page.form.controls.image.setValue('javascript:alert(1)'); page.save(); await fixture.whenStable();
    expect(page.form.invalid).toBe(true); expect(fixture.nativeElement.querySelector('.preview')).toBeNull(); http.expectNone(url);
  });
  it('cancel discards the draft and performs no write', async () => {
    await ready(); createForm(); page.cancel(); expect(page.editor()).toBe('none'); expect(page.form.controls.name.value).toBe(''); http.expectNone(() => true);
  });
  it('creates once, blocks incompatible actions and reloads only after confirmation', async () => {
    await ready(); createForm(); page.save(); page.save(); page.cancel(); page.selectFilter('inactive');
    expect(page.saving()).toBe(true); expect(page.form.disabled).toBe(true); expect(page.filter()).toBe('all');
    const request = http.expectOne(url); expect(request.request.method).toBe('POST'); expect(request.request.body).toEqual(data);
    expect(page.categories()).toEqual([category]); request.flush({ ok: true, msg: 'Creada', category });
    expect(page.editor()).toBe('none'); expect(page.feedback()).toContain('creada correctamente');
    list().flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.saving()).toBe(false);
  });
  it('starting a write cancels a pending list so it cannot restore older data', async () => {
    const old = list(); createForm(); page.save(); expect(old.cancelled).toBe(true);
    http.expectOne(url).flush({ ok: true, msg: 'Creada', category });
    list().flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.categories()).toEqual([category]);
  });
  it('loads current administrative data for editing and preserves the ObjectId', async () => {
    await ready(); page.edit(category); const fresh = http.expectOne(url + '/' + category.id);
    fresh.flush({ ok: true, category: { ...category, description: 'Actual', active: false } }); await fixture.whenStable();
    expect(page.form.controls.description.value).toBe('Actual'); expect(page.form.controls.active.value).toBe(false);
    page.create(); expect(page.editor()).toBe('edit'); page.form.patchValue({ name: 'Pizzas nuevas', active: true }); page.save();
    const request = http.expectOne(url + '/' + category.id); expect(request.request.method).toBe('PATCH');
    expect(request.request.body.id).toBeUndefined(); request.flush({ ok: true, msg: 'Actualizada', category: { ...category, name: 'Pizzas nuevas', description: 'Actual' } });
    list().flush({ ok: true, categories: [{ ...category, name: 'Pizzas nuevas', description: 'Actual' }] });
    await fixture.whenStable(); expect(page.categories()[0]!.id).toBe(category.id);
  });
  it('keeps the form after correctable errors and never exposes server details', async () => {
    await ready(); createForm();
    for (const status of [400, 404, 409, 413]) {
      page.save(); http.expectOne(url).flush({ ok: false, msg: 'private-mongo-error' }, { status, statusText: 'Error' });
      await fixture.whenStable(); expect(page.editor()).toBe('create'); expect(page.form.getRawValue()).toEqual(data);
      expect(page.writeError()).not.toContain('private-mongo-error'); expect(page.saving()).toBe(false);
      if (status === 409) expect(page.writeError()).toContain('inactiva');
    }
  });
  it('requires an explicit, keyboard-accessible confirmation before DELETE', async () => {
    await ready(); page.askDeactivate(category); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.confirmation').textContent).toContain('Pizzas');
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('.confirm-deactivate')); http.expectNone(url + '/' + category.id);
    page.cancel(); expect(page.confirmation()).toBeNull();
    page.askDeactivate(category); page.confirmDeactivate(); page.confirmDeactivate();
    const request = http.expectOne(url + '/' + category.id); expect(request.request.method).toBe('DELETE'); expect(request.request.body).toBeNull();
    request.flush({ ok: true, msg: 'Desactivada', category: { ...category, active: false } });
    list().flush({ ok: true, categories: [{ ...category, active: false }] }); await fixture.whenStable(); expect(page.categories()[0]!.active).toBe(false);
  });
  it('reactivates through PATCH and removes the category from the inactive filter after confirmation', async () => {
    await ready(); page.selectFilter('inactive'); list().flush({ ok: true, categories: [{ ...category, active: false }] });
    page.reactivate({ ...category, active: false }); const request = http.expectOne(url + '/' + category.id);
    expect(request.request.method).toBe('PATCH'); expect(request.request.body).toEqual({ active: true });
    request.flush({ ok: true, msg: 'Actualizada', category }); const refresh = list(); expect(refresh.request.params.get('active')).toBe('false');
    refresh.flush({ ok: true, categories: [] }); await fixture.whenStable(); expect(page.categories()).toEqual([]);
  });
  for (const status of [0, 500, 503]) it('uncertain write ' + status + ' preserves drafts and allows checking before retry', async () => {
    await ready(); createForm(); page.save(); const request = http.expectOne(url);
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    await fixture.whenStable(); expect(page.uncertain()).toBe(true); expect(page.writeError()).toContain('podría haberse aplicado');
    expect(page.form.getRawValue()).toEqual(data); page.save(); http.expectNone(url);
    page.refresh(); list().flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.uncertain()).toBe(false);
  });
  it('distinguishes a confirmed write from a failed subsequent list refresh', async () => {
    await ready(); createForm(); page.save(); http.expectOne(url).flush({ ok: true, msg: 'Creada', category });
    list().flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable();
    expect(page.feedback()).toContain('creada correctamente'); expect(page.listError()).toContain('temporalmente');
    expect(page.writeError()).toBe(''); expect(page.editor()).toBe('none'); http.expectNone(url);
  });
  it('list failure shows no local catalog and permits a manual refresh', async () => {
    list().error(new ProgressEvent('error')); await fixture.whenStable(); expect(page.categories()).toEqual([]);
    expect(fixture.nativeElement.querySelector('.list-error')).toBeTruthy(); expect(fixture.nativeElement.querySelector('.empty')).toBeNull();
    page.refresh(); await ready(); expect(page.categories()).toEqual([category]);
  });
  it('a 403 blocks actions and rechecks /me without logout or replaying the write', async () => {
    await ready(); createForm(); page.save(); http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' });
    expect(page.blocked()).toBe(true); expect(auth.user()).not.toBeNull(); expect(page.categories()).toEqual([]);
    http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.blocked')).toBeTruthy(); expect(fixture.nativeElement.querySelector('form')).toBeNull();
    page.checkPermissions(); http.expectOne(api + '/auth/me').flush({ ok: true, user });
    list().flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.hasAccess()).toBe(true); http.expectNone(url);
  });
  it('a current role downgrade removes administrative content and routes Home', async () => {
    await ready(); page.refresh(); list().flush({}, { status: 403, statusText: 'Forbidden' });
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'CLIENT_ROLE' } }); await fixture.whenStable();
    expect(auth.user()).not.toBeNull(); expect(page.hasAccess()).toBe(false); expect(page.categories()).toEqual([]);
    expect(TestBed.inject(Router).url).toBe('/home');
  });
  it('a current 401 ends only its session and retires the page', async () => {
    await ready(); page.refresh(); list().flush({}, { status: 401, statusText: 'Unauthorized' }); await fixture.whenStable();
    expect(auth.user()).toBeNull(); expect(page.categories()).toEqual([]); expect(TestBed.inject(Router).url).toContain('/login?returnUrl=');
  });
  it('a replacement session immediately hides old data and ignores its pending response', async () => {
    await ready(); createForm(); page.save(); const old = http.expectOne(url); login('replacement');
    expect(page.hasAccess()).toBe(false); await fixture.whenStable(); expect(old.cancelled).toBe(true);
    expect(page.categories()).toEqual([]); expect(page.editor()).toBe('none'); expect(auth.authenticationSnapshot()!.token).toBe('replacement');
  });
  it('expiration during a write cancels the request and clears the draft', async () => {
    await ready(); createForm(); page.save(); const pending = http.expectOne(url);
    vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1); auth.authenticationSnapshot();
    await fixture.whenStable(); expect(pending.cancelled).toBe(true); expect(page.form.controls.name.value).toBe('');
    expect(TestBed.inject(Router).url).toContain('/login');
  });
  it('destroy cancels requests so late responses cannot update the page', async () => {
    await ready(); createForm(); page.save(); const pending = http.expectOne(url); fixture.destroy();
    expect(pending.cancelled).toBe(true); expect(page.categories()).toEqual([]);
  });
  it('Header logout keeps its navigation to Home during a pending write', async () => {
    await ready(); fixture.destroy();
    const harness = await RouterTestingHarness.create(); const entering = harness.navigateByUrl('/admin/categorias', AdminCategoriesPage);
    await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(api + '/auth/me').flush({ ok: true, user });
    const active = await entering; list().flush({ ok: true, categories: [category] }); await harness.fixture.whenStable();
    active.create(); active.form.setValue(data); active.save(); const pending = http.expectOne(url);
    const header = TestBed.createComponent(Header); header.componentInstance.logout(); await harness.fixture.whenStable();
    expect(pending.cancelled).toBe(true); expect(TestBed.inject(Router).url).toBe('/home');
    http.expectOne(api + '/categories').flush({ ok: true, categories: [] });
    http.expectOne(api + '/products').flush({ ok: true, products: [] });
  });
  it('invalidates the public catalog on success and on uncertain category writes', async () => {
    const invalidate = vi.spyOn(TestBed.inject(ProductService), 'invalidate');
    await ready(); createForm(); page.save(); http.expectOne(url).flush({ ok: true, msg: 'Confirmada', category }); expect(invalidate).toHaveBeenCalledWith();
    list().flush({}, { status: 503, statusText: 'Unavailable' }); page.create(); page.form.setValue(data); page.save(); http.expectOne(url).error(new ProgressEvent('error'));
    expect(invalidate).toHaveBeenLastCalledWith(true);
  });

});
