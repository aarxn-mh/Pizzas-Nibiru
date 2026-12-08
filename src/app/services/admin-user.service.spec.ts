import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { AdminUserService } from './admin-user.service';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';

describe('AdminUserService', () => {
  let service: AdminUserService, auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl, url = api + '/admin/users';
  const admin = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Admin', email: 'admin@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const user = { ...admin, id: 'b'.repeat(24), email: 'cliente@example.com', role: 'CLIENT_ROLE' as const, active: true };
  function login(role = 'ADMIN_ROLE', token = 'demo') {
    auth.login({ email: admin.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, token, expiresIn: 1800, user: { ...admin, role } });
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    service = TestBed.inject(AdminUserService); auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); vi.restoreAllMocks(); });
  const mutation = (changes = {}) => ({ ok: true, msg: 'Confirmado', user: { ...user, ...changes } });
  it('constructs without eager HTTP or circular injection and has no creation method', () => {
    expect(service).toBeTruthy(); expect('createUser' in service).toBe(false); http.expectNone(() => true);
  });
  it('rejects visitors and clients before making administrative HTTP requests', () => {
    let status = 0; service.getUsers().subscribe({ error: error => status = error.status }); expect(status).toBe(401);
    login('CLIENT_ROLE'); service.getUsers().subscribe({ error: error => status = error.status }); expect(status).toBe(403); http.expectNone(url);
  });
  it('combines normalized literal q, role and false with HttpParams, preserving server order', () => {
    login(); service.getUsers({ q: ' Ana.* ', role: 'CLIENT_ROLE', active: false }).subscribe(result => {
      expect(result.users.map(item => item.firstName)).toEqual(['Zeta', 'Alfa']); expect(Object.isFrozen(result.users)).toBe(true);
    });
    const request = http.expectOne(req => req.url === url);
    expect(request.request.method).toBe('GET'); expect(request.request.params.keys()).toEqual(['q', 'role', 'active']);
    expect(request.request.params.get('q')).toBe('Ana.*'); expect(request.request.params.get('active')).toBe('false');
    expect(request.request.headers.get('Authorization')).toBe('Bearer demo');
    request.flush({ ok: true, users: [{ ...user, firstName: 'Zeta', active: false }, { ...user, id: 'c'.repeat(24), firstName: 'Alfa', active: false }] });
  });
  it('omits blank search and accepts one hundred Unicode points without truncation', () => {
    login(); for (const q of ['', '   ', '🔭'.repeat(100)]) {
      service.getUsers({ q }).subscribe(); const request = http.expectOne(req => req.url === url);
      expect(request.request.params.get('q')).toBe(q.trim() || null); request.flush({ ok: true, users: [] });
    }
  });
  for (const filters of [{ q: '🔭'.repeat(101) }, { q: 1 }, { active: 'false' }, { role: 'ADMIN' }, { unknown: true }, { q: ['ana'] }]) {
    it('rejects invalid filters ' + JSON.stringify(filters), () => {
      login(); let status = 0; service.getUsers(filters as never).subscribe({ error: error => status = error.status }); expect(status).toBe(400); http.expectNone(url);
    });
  }
  it('sends only normalized allowed PATCH fields without replacing the session', () => {
    login(); const before = auth.user(); service.getUserById(user.id).subscribe(); http.expectOne(url + '/' + user.id).flush({ ok: true, user });
    service.updateUser(user.id, { phone: ' extensión libre ', active: false }).subscribe(result => expect(Object.isFrozen(result.user)).toBe(true));
    const request = http.expectOne(url + '/' + user.id); expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ phone: 'extensión libre', active: false }); request.flush(mutation({ phone: 'extensión libre', active: false })); expect(auth.user()).toBe(before);
  });
  it('uses DELETE without body and PATCH to reactivate, never POST', () => {
    login(); service.deactivateUser(user.id).subscribe(); const deletion = http.expectOne(url + '/' + user.id);
    expect(deletion.request.method).toBe('DELETE'); expect(deletion.request.body).toBeNull(); deletion.flush(mutation({ active: false }));
    service.reactivateUser(user.id).subscribe(); const activation = http.expectOne(url + '/' + user.id);
    expect(activation.request.method).toBe('PATCH'); expect(activation.request.body).toEqual({ active: true }); activation.flush(mutation()); http.expectNone(req => req.method === 'POST');
  });
  for (const id of ['123', 'g'.repeat(24), 'a'.repeat(25), 'pizza-pepperoni']) it('rejects ObjectId ' + id + ' on every operation', () => {
    login(); for (const operation of [() => service.getUserById(id), () => service.updateUser(id, { phone: '123' }), () => service.deactivateUser(id), () => service.reactivateUser(id)]) {
      let status = 0; operation().subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    } http.expectNone(req => req.url.startsWith(url));
  });
  for (const body of [{}, { firstName: ' ' }, { lastName: 1 }, { phone: {} }, { active: 'true' }, { email: 'x@example.com' }, { password: 'no' }, { role: 'CLIENT_ROLE' }, { tokenVersion: 1 }, { _id: 'a' }, { $set: { active: true } }]) it('rejects unsafe body ' + JSON.stringify(body), () => {
    login(); let status = 0; service.updateUser(user.id, body as never).subscribe({ error: error => status = error.status }); expect(status).toBe(400); http.expectNone(req => req.url.startsWith(url));
  });
  for (const value of [null, {}, { ok: false, users: [] }, { ok: true, users: {} }, { ok: true, users: [{ ...user, active: 'true' }] }, { ok: true, users: [{ ...user, passwordHash: 'hidden' }] }, { ok: true, users: [{ ...user, role: 'ADMIN' }] }, { ok: true, users: [user, { ...user, id: user.id.toUpperCase() }] }, { ok: true, users: [{ ...user, id: 'x' }] }, { ok: true, users: [{ ...user, email: 'invalid' }] }, { ok: true, users: [], token: 'hidden' }]) it('rejects invalid list response ' + JSON.stringify(value), () => {
    login(); let status = 0; service.getUsers().subscribe({ error: error => status = error.status }); http.expectOne(url).flush(value); expect(status).toBe(502);
  });
  it('rejects mismatched filters, identities and mutation confirmations', () => {
    login(); let status = 0;
    service.getUsers({ active: false }).subscribe({ error: error => status = error.status }); http.expectOne(url + '?active=false').flush({ ok: true, users: [user] }); expect(status).toBe(502);
    service.getUserById(user.id).subscribe({ error: error => status = error.status }); http.expectOne(url + '/' + user.id).flush({ ok: true, user: { ...user, id: 'd'.repeat(24) } }); expect(status).toBe(502);
    for (const value of [mutation({ phone: 'otra' }), { ok: true, user }, mutation({ role: 'ADMIN_ROLE' })]) {
      service.updateUser(user.id, { phone: '123' }).subscribe({ error: error => status = error.status }); http.expectOne(url + '/' + user.id).flush(value); expect(status).toBe(502);
    }
  });
  it('drops old session replies and an old finalizer cannot unlock a newer write', () => {
    login(); let emitted = false;
    service.updateUser(user.id, { phone: 'antes' }).subscribe(() => emitted = true); const old = http.expectOne(url + '/' + user.id);
    auth.logout(); login('ADMIN_ROLE', 'nuevo'); service.updateUser(user.id, { phone: 'actual' }).subscribe(); const current = http.expectOne(url + '/' + user.id);
    old.flush(mutation({ phone: 'antes' })); expect(emitted).toBe(false);
    let status = 0; service.deactivateUser(user.id).subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    current.flush(mutation({ phone: 'actual' })); service.deactivateUser(user.id).subscribe(); http.expectOne(url + '/' + user.id).flush(mutation({ active: false }));
  });
  it('drops a pending reply after a live role loss and rejects expiry before HTTP', () => {
    login(); let emitted = false; service.getUsers().subscribe(() => emitted = true); const old = http.expectOne(url);
    auth.getMe().subscribe(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...admin, role: 'CLIENT_ROLE' } }); old.flush({ ok: true, users: [user] }); expect(emitted).toBe(false);
    login(); vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1);
    let status = 0; service.getUsers().subscribe({ error: error => status = error.status }); expect(status).toBe(401); http.expectNone(url);
  });
});
