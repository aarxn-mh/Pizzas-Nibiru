import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpHeaders, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { AuthService, authErrorMessage } from './auth.service';
import { CartService } from './cart';
import { environment } from '../../environments/environment';

describe('AuthService', () => {
  let auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl;
  const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', email: 'ana@example.com', phone: '123', role: 'CLIENT_ROLE' };
  const credentials = { email: ' ANA@EXAMPLE.COM ', password: '  Nibiru 🔭 demo ' };
  const response = (changes = {}) => ({ ok: true, token: 'token-a', expiresIn: 1800, user, ...changes });
  function login(changes = {}) {
    auth.login(credentials).subscribe();
    http.expectOne(api + '/auth/login').flush(response(changes));
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); vi.useRealTimers(); });

  it('starts unauthenticated without constructor requests', () => {
    expect(auth.isAuthenticated()).toBe(false); expect(auth.user()).toBeNull(); expect(auth.role()).toBeNull();
    http.expectNone(() => true);
  });
  it('registers exactly six normalized fields without authenticating', () => {
    auth.register({ ...credentials, firstName: ' Ana ', lastName: ' Demo ', phone: ' 123 ', confirmPassword: credentials.password }).subscribe();
    const req = http.expectOne(api + '/auth/register');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ firstName: 'Ana', lastName: 'Demo', phone: '123', email: 'ana@example.com', password: credentials.password, confirmPassword: credentials.password });
    req.flush({ ok: true, msg: 'Creado' }, { status: 201, statusText: 'Created' });
    expect(auth.user()).toBeNull();
  });
  it('accepts the response without tokenType and sends only email and unchanged password', () => {
    auth.login(credentials).subscribe(value => expect(Object.keys(value).sort()).toEqual(['expiresIn', 'ok', 'token', 'user']));
    const req = http.expectOne(api + '/auth/login');
    expect(req.request.body).toEqual({ email: 'ana@example.com', password: credentials.password });
    req.flush(response()); expect(auth.user()).toEqual(user); expect(auth.isAuthenticated()).toBe(true);
    expect(Object.isFrozen(auth.user())).toBe(true);
  });
  it('rejects incomplete and invalid responses', () => {
    for (const value of [null, {}, response({ ok: false }), response({ token: '' }), response({ token: 'bad token' }),
      response({ expiresIn: 0 }), response({ expiresIn: 1.5 }), response({ expiresIn: 1801 }),
      response({ user: null }), response({ user: { ...user, role: 'ADMIN' } }), response({ user: { ...user, phone: 123 } })]) {
      let status: number | undefined;
      auth.login(credentials).subscribe({ error: error => status = error.status });
      http.expectOne(api + '/auth/login').flush(value);
      expect(status).toBe(502); expect(auth.user()).toBeNull();
    }
  });
  it('updates public data from /me without replacing the token or expiration', () => {
    login(); const before = auth.authenticationSnapshot()!;
    auth.reportProfileUnavailable(before.generation);
    expect(auth.notice()).not.toBe('');
    auth.getMe().subscribe(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, firstName: 'Actualizada', role: 'ADMIN_ROLE' } });
    expect(auth.role()).toBe('ADMIN_ROLE'); expect(auth.user()?.firstName).toBe('Actualizada');
    expect(auth.authenticationSnapshot()?.token).toBe(before.token); expect(auth.authenticationSnapshot()?.expiresAt).toBe(before.expiresAt);
    expect(auth.notice()).toBe('');
  });
  it('ignores older Login replies and replies after logout', () => {
    auth.login(credentials).subscribe(); const older = http.expectOne(api + '/auth/login');
    auth.login(credentials).subscribe(); const newer = http.expectOne(api + '/auth/login');
    newer.flush(response({ token: 'new', user: { ...user, id: 'b' } })); older.flush(response());
    expect(auth.user()?.id).toBe('b');
    auth.login(credentials).subscribe(); const pending = http.expectOne(api + '/auth/login');
    auth.logout(); pending.flush(response()); expect(auth.user()).toBeNull();
  });
  it('ignores stale /me and rejects another identity in a current response', () => {
    login(); auth.getMe().subscribe(); const pending = http.expectOne(api + '/auth/me');
    login({ user: { ...user, id: 'b' }, token: 'b' }); pending.flush({ ok: true, user });
    expect(auth.user()?.id).toBe('b');
    let status: number | undefined; auth.getMe().subscribe({ error: error => status = error.status });
    http.expectOne(api + '/auth/me').flush({ ok: true, user });
    expect(status).toBe(502); expect(auth.user()?.id).toBe('b');
  });
  it('applies the cart policy for guest, same user, different user, failed login and logout', () => {
    const cart = TestBed.inject(CartService);
    cart.addProduct('pizza-pepperoni'); login(); expect(cart.totalQuantity()).toBe(0);
    cart.addProduct('pizza-pepperoni', 2); login(); expect(cart.totalQuantity()).toBe(2);
    auth.login(credentials).subscribe({ error: () => {} });
    http.expectOne(api + '/auth/login').flush({}, { status: 401, statusText: 'Unauthorized' }); expect(cart.totalQuantity()).toBe(2);
    login({ user: { ...user, id: 'b' } }); expect(cart.totalQuantity()).toBe(0);
    cart.addProduct('pizza-pepperoni'); auth.logout(); expect(cart.totalQuantity()).toBe(0);
    cart.addProduct('pizza-pepperoni'); auth.logout(); expect(cart.totalQuantity()).toBe(1);
  });
  it('expires from request start and cancels old timers after reauthentication', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); const start = Date.now();
    auth.login(credentials).subscribe(); const pending = http.expectOne(api + '/auth/login');
    vi.advanceTimersByTime(1000); pending.flush(response({ expiresIn: 3 }));
    expect(auth.authenticationSnapshot()?.expiresAt).toBe(start + 3000);
    vi.advanceTimersByTime(1000); login({ expiresIn: 10 });
    vi.advanceTimersByTime(1500); expect(auth.isAuthenticated()).toBe(true);
    vi.advanceTimersByTime(8500); expect(auth.isAuthenticated()).toBe(false);
  });
  it('rechecks real time on focus, visibility and before exposing the token', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    for (const event of ['focus', 'visibilitychange', 'snapshot']) {
      login({ expiresIn: 1 }); vi.setSystemTime(Date.now() + 2000);
      if (event === 'focus') window.dispatchEvent(new Event(event));
      else if (event === 'visibilitychange') document.dispatchEvent(new Event(event));
      else expect(auth.authenticationSnapshot()).toBeNull();
      expect(auth.isAuthenticated()).toBe(false);
    }
  });
  it('does not persist tokens or log credentials', () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem'); const log = vi.spyOn(console, 'log');
    try { login(); auth.logout(); expect(storage).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled(); }
    finally { storage.mockRestore(); log.mockRestore(); }
  });
  it('handles Retry-After only when present and supplies safe network and server messages', () => {
    const hidden = new HttpErrorResponse({ status: 429 });
    expect(authErrorMessage(hidden)).toBe('Demasiados intentos. Inténtalo más tarde.');
    const exposed = new HttpErrorResponse({ status: 429, headers: new HttpHeaders({ 'Retry-After': '60' }) });
    expect(authErrorMessage(exposed)).toContain('60 segundos');
    expect(authErrorMessage(new HttpErrorResponse({ status: 0 }))).toContain('comunicar');
    expect(authErrorMessage(new HttpErrorResponse({ status: 500, error: 'sensitive detail' }))).not.toContain('sensitive detail');
  });
  it('does not call /me without a session and rejects an already-expired Login response', () => {
    let status: number | undefined;
    auth.getMe().subscribe({ error: error => status = error.status });
    expect(status).toBe(401); http.expectNone(() => true);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    auth.login(credentials).subscribe({ error: error => status = error.status });
    const pending = http.expectOne(api + '/auth/login');
    vi.advanceTimersByTime(2000); pending.flush(response({ expiresIn: 1 }));
    expect(status).toBe(502); expect(auth.user()).toBeNull();
  });
});
