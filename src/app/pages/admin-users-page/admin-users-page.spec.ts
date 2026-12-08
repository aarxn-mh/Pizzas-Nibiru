import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { AdminUsersPage } from './admin-users-page';
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { routes } from '../../app.routes';
import { AdminUserDto } from '../../interfaces/user.interface';

describe('AdminUsersPage', () => {
  let fixture: ComponentFixture<AdminUsersPage>, page: AdminUsersPage, http: HttpTestingController, auth: AuthService;
  const api = environment.apiUrl, url = api + '/admin/users';
  const admin = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Admin', email: 'admin@example.com', phone: '123', role: 'ADMIN_ROLE' as const };
  const user: AdminUserDto = { ...admin, id: 'b'.repeat(24), email: 'cliente@example.com', role: 'CLIENT_ROLE', active: true };
  const adminDto: AdminUserDto = { ...admin, active: true };
  function login(token = 'demo') { auth.login({ email: admin.email, password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token, expiresIn: 1800, user: admin }); }
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminUsersPage], providers: [provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login(); fixture = TestBed.createComponent(AdminUsersPage); page = fixture.componentInstance;
  });
  afterEach(() => { fixture.destroy(); http.verify(); vi.restoreAllMocks(); });
  const list = () => http.expectOne(req => req.url === url && req.method === 'GET');
  async function ready(users: readonly AdminUserDto[] = [user, adminDto]) { list().flush({ ok: true, users }); await fixture.whenStable(); }
  function edit(current = user) { page.edit(current); http.expectOne(url + '/' + current.id).flush({ ok: true, user: current }); }
  const success = (changes = {}) => ({ ok: true, msg: 'Confirmado', user: { ...user, ...changes } });
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  it('renders real accounts, navigation and admin read-only actions without creation', async () => {
    expect(page.loading()).toBe(true); await ready();
    expect(fixture.nativeElement.querySelector('h1').textContent).toBe('Administración de usuarios'); expect(page.loadedCount()).toBe(2);
    expect(fixture.nativeElement.querySelectorAll('.admin-nav a').length).toBe(4); expect(fixture.nativeElement.querySelector('.admin-nav [aria-current]').getAttribute('href')).toBe('/admin/usuarios');
    expect(fixture.nativeElement.querySelector('a[href="/admin/cupones"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.edit-user').length).toBe(1); expect(fixture.nativeElement.querySelectorAll('.consult-user').length).toBe(2);
    expect(fixture.nativeElement.textContent).toContain('Solo lectura'); expect(fixture.nativeElement.textContent).not.toContain('Nuevo usuario'); http.expectNone(req => req.method === 'POST');
  });
  it('shows empty and recoverable list errors without local fallback users', async () => {
    list().flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable(); expect(page.users()).toEqual([]); expect(page.listError()).toContain('temporalmente');
    page.refresh(); await ready([]); expect(fixture.nativeElement.querySelector('.empty').textContent).toContain('No hay usuarios');
  });
  it('debounces search, combines filters, cancels earlier reads and avoids duplicate requests', async () => {
    await ready(); page.search.setValue(' ana '); await delay(60); http.expectNone(req => req.url === url);
    page.selectRole('CLIENT_ROLE'); const old = list(); expect(old.request.params.get('q')).toBe('ana');
    page.selectState('inactive'); expect(old.cancelled).toBe(true); const current = list();
    expect(current.request.params.get('active')).toBe('false'); expect(current.request.params.get('role')).toBe('CLIENT_ROLE');
    current.flush({ ok: true, users: [{ ...user, active: false }] }); await delay(330); http.expectNone(req => req.url === url);
    page.search.setValue('otra'); await delay(330); const older = list(); page.search.setValue('nueva'); expect(older.cancelled).toBe(true);
    await delay(330); list().flush({ ok: true, users: [] }); await fixture.whenStable(); expect(page.users()).toEqual([]);
  });
  it('rejects overlong Unicode search and does not repeat normalized whitespace', async () => {
    await ready(); page.search.setValue('🔭'.repeat(101)); await delay(330); expect(page.search.invalid).toBe(true); http.expectNone(req => req.url === url);
    page.search.setValue(' ana '); await delay(330); await ready(); page.search.setValue('ana  '); await delay(330); http.expectNone(req => req.url === url);
  });
  it('consults current details, cancels an older selection and closes without writing', async () => {
    await ready(); page.consult(user); const old = http.expectOne(url + '/' + user.id); page.consult(adminDto); expect(old.cancelled).toBe(true);
    http.expectOne(url + '/' + admin.id).flush({ ok: true, user: adminDto }); await fixture.whenStable();
    expect(page.viewed()?.id).toBe(admin.id); expect(fixture.nativeElement.querySelectorAll('dl dt').length).toBe(7);
    expect(fixture.nativeElement.querySelector('.save-user')).toBeNull(); page.closePanel(); expect(page.viewed()).toBeNull();
  });
  it('sends only changed personal fields without replacing the session or invalidating the catalog', async () => {
    await ready(); const catalog = TestBed.inject(ProductService), before = catalog.state(), session = auth.user(); edit();
    expect(page.editingId()).toBe(user.id); expect(page.form.getRawValue()).toEqual({ firstName: user.firstName, lastName: user.lastName, phone: user.phone });
    page.form.controls.phone.setValue(' extensión libre '); page.save(); page.save(); const request = http.expectOne(url + '/' + user.id);
    expect(request.request.method).toBe('PATCH'); expect(request.request.body).toEqual({ phone: 'extensión libre' }); expect(page.form.disabled).toBe(true);
    request.flush(success({ phone: 'extensión libre' })); list().flush({ ok: true, users: [{ ...user, phone: 'extensión libre' }] }); await fixture.whenStable();
    expect(page.editing()).toBeNull(); expect(auth.user()).toBe(session); expect(catalog.state()).toBe(before); expect(page.feedback()).toContain('actualizado');
  });
  it('rejects whitespace, empty patches and discards a cancelled draft', async () => {
    await ready(); edit(); page.save(); expect(page.writeError()).toContain('No hay cambios');
    page.form.controls.firstName.setValue(' '); page.save(); await fixture.whenStable(); expect(page.form.touched).toBe(true); expect(document.activeElement?.id).toBe('user-firstName');
    expect(fixture.nativeElement.querySelector('#user-firstName').getAttribute('aria-invalid')).toBe('true'); http.expectNone(req => req.url.startsWith(url));
    page.closePanel(); expect(page.editingId()).toBeNull(); expect(page.form.controls.firstName.value).toBe('');
  });
  it('edits inactive clients and refuses to open an administrator editor or confirmation', async () => {
    await ready(); page.edit(adminDto); page.askState(adminDto, false); http.expectNone(url + '/' + admin.id); expect(page.confirmation()).toBeNull();
    edit({ ...user, active: false }); page.form.controls.lastName.setValue('Nuevo'); page.save();
    const request = http.expectOne(url + '/' + user.id); expect(request.request.body).toEqual({ lastName: 'Nuevo' }); request.flush(success({ lastName: 'Nuevo', active: false }));
    await ready([{ ...user, lastName: 'Nuevo', active: false }]);
  });
  it('shows read-only details when a fresh editor read reports a promoted account', async () => {
    await ready(); page.edit(user); http.expectOne(url + '/' + user.id).flush({ ok: true, user: { ...user, role: 'ADMIN_ROLE' } }); await ready([{ ...user, role: 'ADMIN_ROLE' }]);
    expect(page.editing()).toBeNull(); expect(page.viewed()?.role).toBe('ADMIN_ROLE'); expect(fixture.nativeElement.querySelector('.edit-user')).toBeNull();
  });
  for (const active of [false, true]) it('confirms exactly one ' + (active ? 'reactivation' : 'deactivation'), async () => {
    await ready([{ ...user, active: !active }]); page.askState({ ...user, active: !active }, active); await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.confirmation').textContent).toContain(user.email); expect(document.activeElement?.classList.contains('confirm-state')).toBe(true);
    page.confirmState(); page.confirmState(); page.closePanel(); const request = http.expectOne(url + '/' + user.id);
    expect(request.request.method).toBe(active ? 'PATCH' : 'DELETE'); expect(request.request.body).toEqual(active ? { active: true } : null);
    request.flush(success({ active })); await ready([{ ...user, active }]); expect(page.confirmation()).toBeNull();
  });
  for (const status of [400, 404, 409, 413]) it('retains a draft after recoverable error ' + status, async () => {
    await ready(); edit(); page.form.controls.phone.setValue('Borrador'); page.save(); http.expectOne(url + '/' + user.id).flush({}, { status, statusText: 'Error' });
    expect(page.form.controls.phone.value).toBe('Borrador'); expect(page.editingId()).toBe(user.id); http.expectNone(req => req.url.startsWith(url));
    if (status === 409) { page.save(); http.expectNone(url + '/' + user.id); page.reloadEditor(); http.expectOne(url + '/' + user.id).flush({ ok: true, user: { ...user, phone: 'Actual' } }); expect(page.form.controls.phone.value).toBe('Actual'); }
  });
  it('requires a fresh list after a state conflict before another confirmation', async () => {
    await ready(); page.askState(user, false); page.confirmState(); http.expectOne(url + '/' + user.id).flush({}, { status: 409, statusText: 'Conflict' });
    page.confirmState(); http.expectNone(url + '/' + user.id); page.refresh(); await ready(); expect(page.confirmation()).toBeNull(); expect(page.conflict()).toBe(false);
  });
  for (const status of [0, 500, 503]) it('checks an uncertain write ' + status + ' without retrying', async () => {
    await ready(); edit(); page.form.controls.phone.setValue('Borrador'); page.save(); const request = http.expectOne(url + '/' + user.id);
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    expect(page.uncertain()).toBe(true); page.save(); http.expectNone(url + '/' + user.id);
    page.refresh(); await ready(); expect(page.uncertain()).toBe(false); expect(page.conflict()).toBe(true); expect(page.form.controls.phone.value).toBe('Borrador');
  });
  it('keeps confirmed success separate from a failed list reload', async () => {
    await ready(); edit(); page.form.controls.phone.setValue('Cambio'); page.save(); http.expectOne(url + '/' + user.id).flush(success({ phone: 'Cambio' }));
    list().flush({}, { status: 503, statusText: 'Unavailable' }); await fixture.whenStable(); expect(page.feedback()).toContain('actualizado correctamente'); expect(page.listError()).not.toBe(''); expect(page.uncertain()).toBe(false);
  });
  it('handles target promotion 403 through /me and a new list without closing the requester session', async () => {
    await ready(); edit(); page.form.controls.phone.setValue('Cambio'); page.save(); http.expectOne(url + '/' + user.id).flush({}, { status: 403, statusText: 'Forbidden' });
    expect(page.blocked()).toBe(true); expect(page.users()).toEqual([]); expect(auth.isAuthenticated()).toBe(true);
    http.expectOne(api + '/auth/me').flush({ ok: true, user: admin }); expect(page.blocked()).toBe(true);
    list().flush({ ok: true, users: [{ ...user, role: 'ADMIN_ROLE' }] }); await fixture.whenStable();
    expect(page.blocked()).toBe(false); expect(auth.role()).toBe('ADMIN_ROLE'); expect(fixture.nativeElement.querySelector('.edit-user')).toBeNull(); http.expectNone(req => req.method === 'PATCH');
  });
  it('stays blocked on failed permission checks and does not loop after a recovery 403', async () => {
    await ready(); page.consult(user); http.expectOne(url + '/' + user.id).flush({}, { status: 403, statusText: 'Forbidden' });
    http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); expect(page.blocked()).toBe(true);
    page.checkPermissions(); http.expectOne(api + '/auth/me').flush({ ok: true, user: admin }); list().flush({}, { status: 403, statusText: 'Forbidden' });
    expect(page.blocked()).toBe(true); http.expectNone(() => true);
  });
  it('removes private data and navigates Home if /me confirms a real role loss', async () => {
    await ready(); page.consult(user); http.expectOne(url + '/' + user.id).flush({}, { status: 403, statusText: 'Forbidden' });
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...admin, role: 'CLIENT_ROLE' } }); await fixture.whenStable();
    expect(page.users()).toEqual([]); expect(page.editing()).toBeNull(); expect(TestBed.inject(Router).url).toBe('/home');
  });
  it('returns to Login on revocation and discards private state', async () => {
    await ready(); page.consult(user); http.expectOne(url + '/' + user.id).flush({}, { status: 401, statusText: 'Unauthorized' }); await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fadmin%2Fusuarios'); expect(page.users()).toEqual([]);
  });
  it('cancels stale reads on expiry without polling', async () => {
    await ready(); page.consult(user); const pending = http.expectOne(url + '/' + user.id);
    vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1); window.dispatchEvent(new Event('focus')); await fixture.whenStable();
    expect(pending.cancelled).toBe(true); expect(page.viewed()).toBeNull(); expect(TestBed.inject(Router).url).toContain('/login?returnUrl=');
  });
  it('guards visitor entry with the exact users return', async () => {
    await ready(); fixture.destroy(); auth.logout(); const harness = await RouterTestingHarness.create(); await harness.navigateByUrl('/admin/usuarios');
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fadmin%2Fusuarios'); http.expectNone(url);
  });
});
