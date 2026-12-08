import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { AdminProductsPage } from './admin-products-page';
import { AdminCategoriesPage } from '../admin-categories-page/admin-categories-page';
import { ProductService } from '../../services/product';
import { AuthService } from '../../services/auth.service';
import { Header } from '../../components/header/header';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { routes } from '../../app.routes';
import { Category } from '../../interfaces/category.interface';
import { Product, PRODUCT_IMAGE_OPTIONS } from '../../interfaces/product.interface';

describe('AdminProductsPage', () => {
  let fixture: ComponentFixture<AdminProductsPage>, page: AdminProductsPage, http: HttpTestingController, auth: AuthService;
  const api = environment.apiUrl, url = api + '/admin/products', catUrl = api + '/admin/categories';
  const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const category: Category = { id: '2'.repeat(24), name: 'Pizzas reales', description: 'Catálogo', image: PRODUCT_IMAGE_OPTIONS[0].value, active: true };
  const other: Category = { ...category, id: '3'.repeat(24), name: 'Pastas reales' };
  const product: Product = { id: '1'.repeat(24), name: 'Pizza', description: 'Descripción actual', price: 189.5, image: PRODUCT_IMAGE_OPTIONS[0].value, categoryId: category.id, active: true, available: true, featured: false };
  const data = { name: product.name, description: product.description, price: '189.50', image: product.image, categoryId: category.id, active: true, available: true, featured: false };
  function login(token = 'demo') { auth.login({ email: user.email, password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, user, token, expiresIn: 1800 }); }
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminProductsPage], providers: [provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login(); fixture = TestBed.createComponent(AdminProductsPage); page = fixture.componentInstance;
  });
  afterEach(() => { fixture.destroy(); http.verify(); vi.restoreAllMocks(); });
  const list = () => http.expectOne(request => request.url === url && request.method === 'GET');
  async function ready(products: readonly Product[] = [product], categories: readonly Category[] = [category, other]) {
    list().flush({ ok: true, products }); http.expectOne(catUrl).flush({ ok: true, categories }); await fixture.whenStable();
  }
  function createForm() { page.create(); page.form.setValue(data); }
  function edit(current = product) { page.edit(current); http.expectOne(url + '/' + current.id).flush({ ok: true, product: current }); }
  const success = (current = product) => ({ ok: true, msg: 'Confirmado', product: current });
  it('loads server products and real categories, displays MXN, category names and three independent states', async () => {
    expect(page.loading()).toBe(true); expect(page.categoriesLoading()).toBe(true);
    await ready([{ ...product, available: false, featured: true }]);
    const text = fixture.nativeElement.querySelector('.product-row').textContent;
    expect(text).toContain(category.name); expect(text).toContain('189.50'); expect(text).toContain('No disponible'); expect(text).toContain('Destacado');
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Administración de productos'); expect(page.loadedCount()).toBe(1);
  });
  it('shows loading and empty states without local products', async () => {
    fixture.detectChanges(); expect(fixture.nativeElement.querySelector('.list-loading').getAttribute('role')).toBe('status');
    await ready([]); expect(fixture.nativeElement.querySelector('.empty').textContent).toContain('No hay productos'); expect(page.products()).toEqual([]);
  });
  it('combines HTTP filters, cancels older requests and retains server ordering', async () => {
    await ready(); page.selectCategory(category.id); const old = list();
    page.selectFilter('inactive'); expect(old.cancelled).toBe(true); const middle = list();
    page.selectAvailability('inactive'); expect(middle.cancelled).toBe(true); const current = list();
    expect(current.request.params.get('category')).toBe(category.id); expect(current.request.params.get('active')).toBe('false'); expect(current.request.params.get('available')).toBe('false');
    current.flush({ ok: true, products: [{ ...product, name: 'Z', active: false, available: false }, { ...product, id: '4'.repeat(24), name: 'A', active: false, available: false }] });
    await fixture.whenStable(); expect(page.products().map(item => item.name)).toEqual(['Z', 'A']); expect(fixture.nativeElement.querySelector('.count').textContent).toContain('según los filtros');
  });
  it('validates whitespace, price, category and only three accessible images', async () => {
    await ready(); page.create(); page.form.patchValue({ name: ' ', description: ' ' }); page.save(); await fixture.whenStable();
    expect(page.form.touched).toBe(true); expect(document.activeElement?.id).toBe('product-name'); expect(fixture.nativeElement.querySelectorAll('.field-error').length).toBe(4);
    expect(fixture.nativeElement.querySelectorAll('.image-option').length).toBe(3); expect(page.form.controls.available.value).toBe(true); expect(page.form.controls.active.value).toBe(true); expect(page.form.controls.featured.value).toBe(false); http.expectNone(url);
  });
  it('previews actual image selection and rejects arbitrary URLs', async () => {
    await ready(); page.create(); await fixture.whenStable();
    (fixture.nativeElement.querySelectorAll('input[type=radio]')[1] as HTMLInputElement).click(); await fixture.whenStable();
    expect(page.form.controls.image.value).toBe(PRODUCT_IMAGE_OPTIONS[1].value); expect(fixture.nativeElement.querySelector('.preview').getAttribute('src')).toBe(PRODUCT_IMAGE_OPTIONS[1].value);
    page.form.controls.image.setValue('https://example.com'); page.save(); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('.preview')).toBeNull(); http.expectNone(url);
  });
  for (const price of ['0.29', '0.01']) it('sends exact decimal price ' + price + ' as a JSON number', async () => {
    await ready(); createForm(); page.form.controls.price.setValue(price); page.save(); const request = http.expectOne(url);
    expect(request.request.body.price).toBe(Number(price)); expect(request.request.body.priceCents).toBeUndefined(); request.flush(success({ ...product, price: Number(price) })); list().flush({ ok: true, products: [] }); await fixture.whenStable();
  });
  for (const price of ['1.005', '90071992547409.9001', '0', '-1', 'Infinity']) it('does not send invalid text price ' + price, async () => {
    await ready(); createForm(); page.form.controls.price.setValue(price); page.save(); expect(page.form.invalid).toBe(true); http.expectNone(url);
  });
  it('creates only once, permits duplicate names and cancels a pending list before the write', async () => {
    http.expectOne(catUrl).flush({ ok: true, categories: [category] }); const old = list(); createForm(); page.save(); page.save(); page.cancel(); page.selectFilter('inactive');
    expect(old.cancelled).toBe(true); expect(page.form.disabled).toBe(true); expect(page.filter()).toBe('all');
    const request = http.expectOne(url); expect(request.request.method).toBe('POST'); expect(request.request.body).toEqual({ ...data, price: 189.5 }); expect(page.products()).toEqual([]);
    request.flush(success()); expect(page.feedback()).toContain('Producto creado'); list().flush({ ok: true, products: [product, { ...product, id: '4'.repeat(24) }] }); await fixture.whenStable(); expect(page.products().length).toBe(2);
  });
  it('edits fresh administrative data, resets the form, preserves the ID outside the body and updates fields', async () => {
    await ready(); edit({ ...product, description: 'Actual', active: false }); expect(page.form.controls.description.value).toBe('Actual'); expect(page.editingId()).toBe(product.id);
    page.create(); expect(page.editor()).toBe('edit'); page.form.patchValue({ description: 'Nueva', price: '0.29', image: PRODUCT_IMAGE_OPTIONS[1].value, categoryId: other.id, available: false, featured: true }); page.save();
    const request = http.expectOne(url + '/' + product.id); expect(request.request.method).toBe('PATCH'); expect(request.request.body.id).toBeUndefined(); expect(request.request.body.price).toBe(.29);
    const changed = { ...product, ...request.request.body }; request.flush(success(changed)); list().flush({ ok: true, products: [changed] }); await fixture.whenStable(); expect(page.editor()).toBe('none');
  });
  it('discards drafts and confirmations without writing', async () => {
    await ready(); createForm(); page.cancel(); expect(page.form.controls.name.value).toBe(''); expect(page.editor()).toBe('none'); page.askDeactivate(product); page.cancel(); expect(page.confirmation()).toBeNull(); http.expectNone(() => true);
  });
  it('only assigns active categories when creating and does not pick one automatically', async () => {
    await ready([product], [category, { ...other, active: false }]); page.create(); expect(page.form.controls.categoryId.value).toBe(''); expect(page.assignableCategories().map(item => item.id)).toEqual([category.id]);
    page.form.setValue({ ...data, categoryId: other.id }); page.save(); expect(page.form.controls.categoryId.invalid).toBe(true); http.expectNone(url);
  });
  it('retains an existing inactive category only for its current product', async () => {
    await ready([product], [{ ...category, active: false }, other]); edit(); expect(page.form.controls.categoryId.valid).toBe(true); expect(page.categoryLabel(product)).toContain('inactiva');
    page.form.controls.description.setValue('Nueva'); page.save(); const request = http.expectOne(url + '/' + product.id); expect(request.request.body.categoryId).toBe(category.id);
    request.flush(success({ ...product, description: 'Nueva' })); list().flush({ ok: true, products: [product] }); await fixture.whenStable();
    edit({ ...product, categoryId: other.id }); page.form.controls.categoryId.setValue(category.id); page.save(); expect(page.form.controls.categoryId.invalid).toBe(true); http.expectNone(url);
  });
  it('requires correcting an orphan before editing or reactivating but allows detail and deactivation', async () => {
    const orphan = { ...product, active: false }; await ready([orphan], [other]); expect(page.categoryLabel(orphan)).toContain('inexistente');
    page.reactivate(orphan); expect(page.writeError()).toContain('Usa Editar'); http.expectNone(url + '/' + product.id);
    edit(orphan); page.save(); expect(page.form.controls.categoryId.invalid).toBe(true); page.form.patchValue({ categoryId: other.id, active: true }); page.save();
    http.expectOne(url + '/' + product.id).flush(success({ ...orphan, categoryId: other.id, active: true })); list().flush({ ok: true, products: [orphan] }); await fixture.whenStable();
    page.askDeactivate(orphan); page.confirmDeactivate(); const request = http.expectOne(url + '/' + product.id); expect(request.request.method).toBe('DELETE'); request.flush(success(orphan)); list().flush({ ok: true, products: [] });
  });
  it('distinguishes category lookup failure from a missing category and supports retry', async () => {
    list().flush({ ok: true, products: [product] }); http.expectOne(catUrl).flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable();
    expect(page.categoryLabel(product)).toBe('Categoría sin comprobar'); expect(fixture.nativeElement.textContent).not.toContain('Referencia de categoría inexistente'); page.create(); expect(page.editor()).toBe('none');
    page.reactivate({ ...product, active: false }); expect(page.writeError()).toContain('Comprueba');
    page.refreshCategories(); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.categoriesReady()).toBe(true); expect(page.categoryLabel(product)).toBe(category.name);
  });
  it('shows no-active-category guidance and refresh revalidates an open draft without discarding it', async () => {
    await ready([], [{ ...category, active: false }]); expect(fixture.nativeElement.textContent).toContain('No hay categorías activas'); page.create(); expect(page.editor()).toBe('none');
    page.refreshCategories(); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); createForm(); page.refreshCategories(); expect(page.form.controls.categoryId.invalid).toBe(true);
    http.expectOne(catUrl).flush({ ok: true, categories: [category] }); expect(page.form.valid).toBe(true); expect(page.form.controls.name.value).toBe(product.name);
  });
  it('sends availability and reactivation as independent patches, keeps featured and confirms logical deletion', async () => {
    await ready(); page.toggleAvailability(product); let request = http.expectOne(url + '/' + product.id); expect(request.request.body).toEqual({ available: false }); request.flush(success({ ...product, available: false })); list().flush({ ok: true, products: [product] });
    page.askDeactivate(product); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('.confirmation').textContent).toContain('documento se conserva'); expect(document.activeElement?.className).toContain('confirm-deactivate');
    page.confirmDeactivate(); request = http.expectOne(url + '/' + product.id); expect(request.request.method).toBe('DELETE'); expect(request.request.body).toBeNull(); request.flush(success({ ...product, active: false })); list().flush({ ok: true, products: [] });
    page.reactivate({ ...product, active: false }); request = http.expectOne(url + '/' + product.id); expect(request.request.body).toEqual({ active: true }); request.flush(success()); list().flush({ ok: true, products: [product] });
  });
  it('explains inactive-category public visibility without changing independent states', async () => {
    await ready([{ ...product, featured: true }], [{ ...category, active: false }]); const row = fixture.nativeElement.querySelector('.product-row').textContent;
    expect(row).toContain('No visible públicamente por su categoría inactiva'); expect(row).toContain('Disponible'); expect(row).toContain('Destacado'); expect(page.products()[0]!.active).toBe(true);
  });
  for (const status of [400, 404, 409, 413]) it('preserves the draft for correctable status ' + status + ' without retry', async () => {
    await ready(); createForm(); page.save(); http.expectOne(url).flush({}, { status, statusText: 'Error' }); await fixture.whenStable();
    expect(page.form.getRawValue()).toEqual(data); expect(page.uncertain()).toBe(false); expect(page.editor()).toBe('create'); expect(page.form.enabled).toBe(true); http.expectNone(url);
    if (status === 409) { expect(page.writeError()).toContain('categoría'); expect(page.writeError()).not.toContain('nombre'); page.refreshCategories(); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); }
  });
  for (const status of [0, 500, 503]) it('requires checking uncertain write status ' + status + ' and never automatically replays', async () => {
    await ready(); createForm(); page.save(); const request = http.expectOne(url);
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    expect(page.uncertain()).toBe(true); expect(page.form.getRawValue()).toEqual(data); page.save(); http.expectNone(url);
    page.cancel(); expect(page.uncertain()).toBe(true); page.create(); expect(page.editor()).toBe('none');
    page.refresh(); list().flush({ ok: true, products: [product] }); await fixture.whenStable(); expect(page.uncertain()).toBe(false); expect(page.writeError()).toContain('Revisa');
  });
  it('keeps success separate when the following listing fails', async () => {
    await ready(); createForm(); page.save(); http.expectOne(url).flush(success()); list().flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable();
    expect(page.feedback()).toContain('Producto creado'); expect(page.listError()).toContain('temporalmente'); expect(page.writeError()).toBe(''); expect(page.products()).toEqual([]);
  });
  it('list failure has no local fallback and manual refresh recovers', async () => {
    list().error(new ProgressEvent('error')); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.products()).toEqual([]); expect(fixture.nativeElement.querySelector('.list-error')).toBeTruthy();
    page.refresh(); list().flush({ ok: true, products: [product] }); await fixture.whenStable(); expect(page.loadedCount()).toBe(1);
  });
  it('blocks after 403, clears administrative data, rechecks permissions without logout or write replay', async () => {
    await ready(); createForm(); page.save(); http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' }); expect(page.blocked()).toBe(true); expect(auth.user()).not.toBeNull(); expect(page.products()).toEqual([]); expect(page.categories()).toEqual([]);
    http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('.blocked')).toBeTruthy();
    page.checkPermissions(); http.expectOne(api + '/auth/me').flush({ ok: true, user }); list().flush({ ok: true, products: [product] }); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); await fixture.whenStable(); expect(page.hasAccess()).toBe(true); http.expectNone(url);
  });
  it('a downgrade removes data and navigates Home without ending the session', async () => {
    await ready(); page.refresh(); list().flush({}, { status: 403, statusText: 'Forbidden' }); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'CLIENT_ROLE' } }); await fixture.whenStable();
    expect(page.products()).toEqual([]); expect(page.categories()).toEqual([]); expect(page.hasAccess()).toBe(false); expect(auth.user()).not.toBeNull(); expect(TestBed.inject(Router).url).toBe('/home');
  });
  it('a current 401 retires data and returns to the exact products login destination', async () => {
    await ready(); page.refresh(); list().flush({}, { status: 401, statusText: 'Unauthorized' }); await fixture.whenStable(); expect(auth.user()).toBeNull(); expect(page.products()).toEqual([]); expect(decodeURIComponent(TestBed.inject(Router).url)).toContain('returnUrl=/admin/productos');
  });
  it('a replaced session cancels its pending write and removes its draft and categories', async () => {
    await ready(); createForm(); page.save(); const old = http.expectOne(url); login('replacement'); await fixture.whenStable(); expect(old.cancelled).toBe(true); expect(page.products()).toEqual([]); expect(page.categories()).toEqual([]); expect(page.editor()).toBe('none'); expect(auth.authenticationSnapshot()!.token).toBe('replacement');
  });
  it('expiration during a write cancels it and clears the draft', async () => {
    await ready(); createForm(); page.save(); const pending = http.expectOne(url); vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1); auth.authenticationSnapshot(); await fixture.whenStable(); expect(pending.cancelled).toBe(true); expect(page.form.controls.name.value).toBe(''); expect(TestBed.inject(Router).url).toContain('/login');
  });
  it('destroy cancels list and category reads', () => {
    const pending = list(), categoryPending = http.expectOne(catUrl); fixture.destroy(); expect(pending.cancelled).toBe(true); expect(categoryPending.cancelled).toBe(true);
  });
  it('navigates between both administrative pages with fresh permission checks', async () => {
    await ready(); fixture.destroy(); const harness = await RouterTestingHarness.create();
    const categories = harness.navigateByUrl('/admin/categorias', AdminCategoriesPage); await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(api + '/auth/me').flush({ ok: true, user }); await categories; http.expectOne(catUrl).flush({ ok: true, categories: [] }); await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.querySelector('a[href="/admin/productos"]')).toBeTruthy();
    const products = harness.navigateByUrl('/admin/productos', AdminProductsPage); await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(api + '/auth/me').flush({ ok: true, user }); await products; list().flush({ ok: true, products: [] }); http.expectOne(catUrl).flush({ ok: true, categories: [] }); await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.querySelector('[aria-current="page"]')!.textContent).toBe('Productos');
  });
  it('keeps Header explicit logout navigation to Home while a write is pending', async () => {
    await ready(); fixture.destroy(); const harness = await RouterTestingHarness.create(); const entering = harness.navigateByUrl('/admin/productos', AdminProductsPage); await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(api + '/auth/me').flush({ ok: true, user }); const active = await entering; list().flush({ ok: true, products: [] }); http.expectOne(catUrl).flush({ ok: true, categories: [category] }); await harness.fixture.whenStable();
    active.create(); active.form.setValue(data); active.save(); const pending = http.expectOne(url); const header = TestBed.createComponent(Header); header.componentInstance.logout(); await harness.fixture.whenStable(); expect(pending.cancelled).toBe(true); expect(TestBed.inject(Router).url).toBe('/home');
    http.expectOne(api + '/categories').flush({ ok: true, categories: [] });
    http.expectOne(api + '/products').flush({ ok: true, products: [] });
  });
  it('invalidates confirmed public data before an administrative reload fails and marks uncertain writes', async () => {
    const invalidate = vi.spyOn(TestBed.inject(ProductService), 'invalidate');
    await ready(); createForm(); page.save(); http.expectOne(url).flush(success()); expect(invalidate).toHaveBeenCalledWith();
    list().flush({}, { status: 503, statusText: 'Unavailable' }); expect(page.feedback()).toContain('Producto creado');
    page.create(); page.form.setValue(data); page.save(); http.expectOne(url).error(new ProgressEvent('error'));
    expect(invalidate).toHaveBeenLastCalledWith(true); expect(page.uncertain()).toBe(true);
  });

});
