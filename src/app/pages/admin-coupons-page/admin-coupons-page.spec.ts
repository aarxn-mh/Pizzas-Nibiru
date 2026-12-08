import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { AdminCouponsPage } from './admin-coupons-page';
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { routes } from '../../app.routes';
import { CouponDto } from '../../interfaces/coupon.interface';

describe('AdminCouponsPage', () => {
  let fixture: ComponentFixture<AdminCouponsPage>, page: AdminCouponsPage, http: HttpTestingController, auth: AuthService;
  const api = environment.apiUrl, url = api + '/admin/coupons', at = '2027-01-15T18:30:00.000Z';
  const admin = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Admin', email: 'admin@example.com', phone: '123', role: 'ADMIN_ROLE' as const };
  const coupon: CouponDto = { id: 'b'.repeat(24), code: 'NIBIRU10', description: 'Prueba', discountType: 'PERCENTAGE', value: 10,
    startDate: '2027-01-01T18:30:01.123Z', endDate: '2027-02-01T18:30:02.456Z', minimumAmount: 0, active: true, status: 'CURRENT' };
  function login(token = 'demo') { auth.login({ email: admin.email, password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token, expiresIn: 1800, user: admin }); }
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminCouponsPage], providers: [provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login();
    fixture = TestBed.createComponent(AdminCouponsPage); page = fixture.componentInstance;
  });
  afterEach(() => { fixture.destroy(); http.verify(); vi.restoreAllMocks(); });
  const list = () => http.expectOne(req => req.url === url && req.method === 'GET');
  async function ready(coupons: readonly CouponDto[] = [coupon]) { list().flush({ ok: true, coupons, evaluatedAt: at }); await fixture.whenStable(); }
  function edit(current = coupon) { page.edit(current); http.expectOne(url + '/' + current.id).flush({ ok: true, coupon: current, evaluatedAt: at }); }
  const success = (changes = {}) => ({ ok: true, msg: 'Confirmado', coupon: { ...coupon, ...changes }, evaluatedAt: at });
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  function fillCreate() {
    page.create(); page.form.setValue({ code: ' nibiru10 ', description: ' Prueba ', discountType: 'PERCENTAGE', value: '10',
      minimumAmount: '200', startDate: '2027-01-01T12:30', endDate: '2027-02-01T12:30', active: true }, { emitEvent: false });
  }
  it('should create, render real coupons, four tabs and the checked timestamp', async () => {
    expect(page.loading()).toBe(true); await ready();
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Administración de cupones');
    expect(fixture.nativeElement.querySelectorAll('.admin-nav a').length).toBe(4);
    expect(fixture.nativeElement.querySelector('[aria-current]').getAttribute('href')).toBe('/admin/cupones');
    expect(page.evaluatedAt()).toBe(at); expect(fixture.nativeElement.textContent).toContain('America/Mexico_City');
    expect(fixture.nativeElement.textContent).toContain('Vigente'); expect(page.loadedCount()).toBe(1);
  });
  it('distinguishes confirmed empty, loading and errors without local fallback', async () => {
    list().flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.empty')).toBeNull(); expect(page.listError()).toContain('temporalmente');
    page.refresh(); await ready([]); expect(fixture.nativeElement.querySelector('.empty').textContent).toContain('No hay cupones');
  });
  it('debounces, combines filters and cancels older readings', async () => {
    await ready(); page.search.setValue(' nibiru '); await delay(50); http.expectNone(req => req.url === url);
    page.selectType('PERCENTAGE'); const old = list(); expect(old.request.params.get('q')).toBe('nibiru');
    page.selectState('inactive'); expect(old.cancelled).toBe(true); const previous = list();
    page.selectTemporal('INACTIVE'); expect(previous.cancelled).toBe(true);
    const current = list(); expect(current.request.params.get('active')).toBe('false'); expect(current.request.params.get('status')).toBe('INACTIVE');
    current.flush({ ok: true, coupons: [{ ...coupon, active: false, status: 'INACTIVE' }], evaluatedAt: at });
    await delay(330); http.expectNone(req => req.url === url);
    page.search.setValue('otra'); await delay(330); const older = list(); page.search.setValue('nueva'); expect(older.cancelled).toBe(true);
    await delay(330); await ready([]);
  });
  it('rejects overlong search and normalized duplicates', async () => {
    await ready(); page.search.setValue('🔭'.repeat(101)); await delay(330); expect(page.search.invalid).toBe(true); http.expectNone(req => req.url === url);
    page.search.setValue(' nibiru '); await delay(330); await ready();
    page.search.setValue('nibiru  '); await delay(330); http.expectNone(req => req.url === url);
  });
  it('consults current detail and cancels an incompatible earlier request', async () => {
    await ready(); page.consult(coupon); const old = http.expectOne(url + '/' + coupon.id);
    page.consult({ ...coupon, id: 'c'.repeat(24), code: 'OTRO' }); expect(old.cancelled).toBe(true);
    http.expectOne(url + '/' + 'c'.repeat(24)).flush({ ok: true, coupon: { ...coupon, id: 'c'.repeat(24), code: 'OTRO' }, evaluatedAt: at });
    await fixture.whenStable(); expect(page.viewed()?.code).toBe('OTRO'); page.closePanel(); expect(page.viewed()).toBeNull();
  });
  it('creates normalized data in UTC once, without changing catalog or auth', async () => {
    await ready(); const catalog = TestBed.inject(ProductService), before = catalog.state(), session = auth.user();
    fillCreate(); expect(page.form.valid).toBe(true); page.save(); page.save();
    const request = http.expectOne(url); expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ code: 'NIBIRU10', description: 'Prueba', discountType: 'PERCENTAGE', value: 10,
      minimumAmount: 200, active: true, startDate: '2027-01-01T18:30:00.000Z', endDate: '2027-02-01T18:30:00.000Z' });
    expect(page.form.disabled).toBe(true); request.flush(success(request.request.body)); await ready();
    expect(page.creating()).toBe(false); expect(page.feedback()).toContain('creado'); expect(catalog.state()).toBe(before); expect(auth.user()).toBe(session);
  });
  it('rejects invalid creation and focuses an accessible control', async () => {
    await ready(); page.create(); page.save(); await fixture.whenStable();
    expect(page.form.touched).toBe(true); expect(document.activeElement?.id).toBe('coupon-code');
    expect(fixture.nativeElement.querySelector('#coupon-code').getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('#coupon-code').getAttribute('aria-describedby')).toContain('coupon-code-error');
    expect(fixture.nativeElement.querySelector('#coupon-code-error').textContent).toContain('ASCII');
    http.expectNone(req => req.method === 'POST'); page.closePanel(); expect(page.editorOpen()).toBe(false);
  });
  it('retains a duplicate-code draft and allows correction without a forced reload', async () => {
    await ready(); fillCreate(); page.save(); http.expectOne(url).flush({ ok: false, msg: 'El código ya está reservado, incluso si el cupón está inactivo.' }, { status: 409, statusText: 'Conflict' });
    expect(page.form.controls.description.value).toBe(' Prueba '); expect(page.writeError()).toContain('reservado'); expect(page.conflict()).toBe(false);
    page.form.controls.code.setValue('OTRO10'); page.save(); const request = http.expectOne(url); expect(request.request.body.code).toBe('OTRO10');
    request.flush(success(request.request.body)); await ready();
  });
  it('edits only changed fields and preserves original seconds and milliseconds', async () => {
    await ready(); edit(); expect(page.editingId()).toBe(coupon.id);
    page.form.controls.description.setValue(' Nueva '); page.save();
    const request = http.expectOne(url + '/' + coupon.id); expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ description: 'Nueva' }); request.flush(success({ description: 'Nueva' })); await ready();
  });
  it('sends one changed date as UTC and keeps the other untouched', async () => {
    await ready(); edit(); page.form.controls.endDate.setValue('2027-02-02T12:31'); page.save();
    const request = http.expectOne(url + '/' + coupon.id); expect(request.request.body).toEqual({ endDate: '2027-02-02T18:31:00.000Z' });
    request.flush(success(request.request.body)); await ready();
  });
  it('requires explicit reentry of value after changing type, including equal numeric value', async () => {
    await ready(); edit(); page.form.controls.discountType.setValue('FIXED_AMOUNT');
    expect(page.form.controls.value.value).toBe(''); page.save(); http.expectNone(url + '/' + coupon.id);
    page.form.controls.value.setValue('10'); page.save(); const request = http.expectOne(url + '/' + coupon.id);
    expect(request.request.body).toEqual({ discountType: 'FIXED_AMOUNT', value: 10 });
    request.flush(success(request.request.body)); await ready();
  });
  it('rejects empty patches, invalid ranges and ambiguous local hours; cancel performs no writes', async () => {
    await ready(); edit(); page.save(); expect(page.writeError()).toContain('No hay cambios');
    page.form.controls.endDate.setValue('2020-01-01T12:00'); page.save(); expect(page.form.hasError('period')).toBe(true);
    page.form.controls.startDate.setValue('2021-10-31T01:30'); page.save(); expect(page.form.hasError('startDate')).toBe(true);
    http.expectNone(req => req.method === 'PATCH'); page.closePanel(); expect(page.editingId()).toBeNull();
  });
  for (const active of [false, true]) it('confirms only one state change to ' + active, async () => {
    const current = { ...coupon, active: !active, status: active ? 'INACTIVE' as const : 'CURRENT' as const };
    await ready([current]); page.askState(current, active); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.confirmation').textContent).toContain(coupon.code);
    page.confirmState(); page.confirmState(); const request = http.expectOne(url + '/' + coupon.id);
    expect(request.request.method).toBe(active ? 'PATCH' : 'DELETE'); expect(request.request.body).toEqual(active ? { active: true } : null);
    request.flush(success({ active, status: active ? 'CURRENT' : 'INACTIVE' })); await ready(); expect(page.confirmation()).toBeNull();
  });
  it('reactivation of an expired coupon retains the expired temporal status', async () => {
    const expired: CouponDto = { ...coupon, startDate: '2000-01-01T00:00:00.000Z', endDate: '2001-01-01T00:00:00.000Z', active: false, status: 'INACTIVE' };
    await ready([expired]); page.askState(expired, true); page.confirmState();
    http.expectOne(url + '/' + coupon.id).flush(success({ ...expired, active: true, status: 'EXPIRED' }));
    await ready([{ ...expired, active: true, status: 'EXPIRED' }]); expect(page.coupons()[0]!.status).toBe('EXPIRED');
  });
  for (const status of [400, 404, 409, 413]) it('retains a recoverable draft after HTTP ' + status, async () => {
    await ready(); edit(); page.form.controls.description.setValue('Borrador'); page.save();
    http.expectOne(url + '/' + coupon.id).flush({}, { status, statusText: 'Error' });
    expect(page.form.controls.description.value).toBe('Borrador'); expect(page.editingId()).toBe(coupon.id);
    if (status === 409) { page.save(); http.expectNone(url + '/' + coupon.id); page.reloadEditor(); http.expectOne(url + '/' + coupon.id).flush({ ok: true, coupon, evaluatedAt: at }); }
  });
  for (const status of [0, 500, 503]) it('requires manual verification after uncertain write ' + status, async () => {
    await ready(); edit(); page.form.controls.description.setValue('Borrador'); page.save(); const request = http.expectOne(url + '/' + coupon.id);
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    expect(page.uncertain()).toBe(true); page.save(); http.expectNone(url + '/' + coupon.id);
    page.refresh(); await ready(); expect(page.uncertain()).toBe(false); expect(page.conflict()).toBe(true); expect(page.form.controls.description.value).toBe('Borrador');
  });
  it('keeps confirmed mutation separate from a failed reload', async () => {
    await ready(); edit(); page.form.controls.value.setValue('20'); page.save();
    http.expectOne(url + '/' + coupon.id).flush(success({ value: 20 })); list().flush({}, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable(); expect(page.feedback()).toContain('actualizado'); expect(page.listError()).not.toBe(''); expect(page.uncertain()).toBe(false);
  });
  it('blocks on 403 and verifies /me and a fresh list before recovery', async () => {
    await ready(); edit(); page.form.controls.value.setValue('20'); page.save();
    http.expectOne(url + '/' + coupon.id).flush({}, { status: 403, statusText: 'Forbidden' });
    expect(page.blocked()).toBe(true); expect(page.coupons()).toEqual([]);
    http.expectOne(api + '/auth/me').flush({ ok: true, user: admin }); expect(page.blocked()).toBe(true);
    await ready(); expect(page.blocked()).toBe(false); expect(auth.isAuthenticated()).toBe(true);
  });
  it('remains blocked after a failed permission check without retry loops', async () => {
    await ready(); page.consult(coupon); http.expectOne(url + '/' + coupon.id).flush({}, { status: 403, statusText: 'Forbidden' });
    http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); expect(page.blocked()).toBe(true);
    page.checkPermissions(); http.expectOne(api + '/auth/me').flush({ ok: true, user: admin }); list().flush({}, { status: 403, statusText: 'Forbidden' });
    expect(page.blocked()).toBe(true); http.expectNone(() => true);
  });
  it('removes private state if /me confirms role loss', async () => {
    await ready(); page.consult(coupon); http.expectOne(url + '/' + coupon.id).flush({}, { status: 403, statusText: 'Forbidden' });
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...admin, role: 'CLIENT_ROLE' } });
    await fixture.whenStable(); expect(page.coupons()).toEqual([]); expect(page.editorOpen()).toBe(false);
    expect(TestBed.inject(Router).url).toBe('/home');
  });
  it('redirects current 401 to Login with the safe coupon return', async () => {
    list().flush({}, { status: 401, statusText: 'Unauthorized' }); await fixture.whenStable();
    expect(auth.isAuthenticated()).toBe(false); expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fadmin%2Fcupones');
  });
});
