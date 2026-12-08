
import { computed, signal } from '@angular/core';
import { of } from 'rxjs';
import { ProductService } from './product';
const catalogForAccountTests = { provide: ProductService, useFactory: () => {
  const categories = signal([{ id: '222222222222222222222222', name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true }]);
  const products = signal([
    { id: '111111111111111111111111', name: 'Pizza de prueba', description: 'Prueba', price: 189, image: '/images/home/category-pizza.png', categoryId: categories()[0]!.id, available: true, active: true, featured: true },
    { id: '333333333333333333333333', name: 'Pasta de prueba', description: 'Prueba', price: 129, image: '/images/home/category-pasta.png', categoryId: categories()[0]!.id, available: true, active: true, featured: true },
  ]);
  const snapshot = { categories: categories(), products: products(), confirmedAt: 1 };
  return { categories, products, featuredProducts: computed(() => products().filter(product => product.featured)),
    state: signal({ snapshot, phase: 'ready', error: '', checking: [], unverified: [] }), verified: signal(true), loading: signal(false), updating: signal(false), error: signal(''), hasSnapshot: signal(true),
    refresh: () => of(snapshot), invalidate: () => {}, getHistoricalProduct: () => undefined,
    getProductById: (id: string) => products().find(product => product.id === id), getCategoryById: (id: string) => categories().find(category => category.id === id),
    loadProductDetail: () => of({ status: 'ready' }),
  };
} };
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, HttpHeaders, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { Observable } from 'rxjs';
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
    TestBed.configureTestingModule({ providers: [catalogForAccountTests, provideHttpClient(), provideHttpClientTesting()] });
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
    cart.addProduct('111111111111111111111111'); login(); expect(cart.totalQuantity()).toBe(1); cart.clear();
    cart.addProduct('111111111111111111111111', 2); login(); expect(cart.totalQuantity()).toBe(2);
    auth.login(credentials).subscribe({ error: () => {} });
    http.expectOne(api + '/auth/login').flush({}, { status: 401, statusText: 'Unauthorized' }); expect(cart.totalQuantity()).toBe(2);
    login({ user: { ...user, id: 'b' } }); expect(cart.totalQuantity()).toBe(0);
    cart.addProduct('111111111111111111111111'); auth.logout(); expect(cart.totalQuantity()).toBe(0);
    expect(cart.addProduct('111111111111111111111111')).toBe(true); auth.logout(); expect(cart.totalQuantity()).toBe(0);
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

  it('PATCH is deferred, sends only normalized allowed fields and preserves the session and cart', () => {
    login();
    const cart = TestBed.inject(CartService); cart.addProduct('111111111111111111111111', 2);
    const before = auth.authenticationSnapshot()!;
    const input = { firstName: ' Nueva ', lastName: ' Persona ', phone: ' libre ' };
    const operation = auth.updateMe(input);
    http.expectNone(api + '/auth/me');
    input.firstName = ' Cambio al suscribir ';
    operation.subscribe();
    const req = http.expectOne(api + '/auth/me');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ firstName: 'Cambio al suscribir', lastName: 'Persona', phone: 'libre' });
    expect(auth.user()).toEqual(user);
    req.flush({ ok: true, user: { ...user, firstName: 'Confirmada' } });
    expect(auth.user()!.firstName).toBe('Confirmada');
    expect(auth.authenticationSnapshot()).toEqual({ ...before, user: { ...user, firstName: 'Confirmada' } });
    expect(cart.totalQuantity()).toBe(2);
  });
  it('PATCH accepts partial updates and rejects empty or unexpected runtime fields without HTTP', () => {
    login();
    for (const input of [{}, { phone: ' ' }, { phone: 42 }, { firstName: null }, { email: 'x' }, { phone: '1', id: 'b' }]) {
      let status = 0;
      auth.updateMe(input as never).subscribe({ error: error => status = error.status });
      expect(status).toBe(400); http.expectNone(api + '/auth/me');
    }
    auth.updateMe({ phone: ' 456 ' }).subscribe();
    const request = http.expectOne(api + '/auth/me');
    expect(request.request.body).toEqual({ phone: '456' });
    request.flush({ ok: true, user: { ...user, phone: '456' } });
    expect(auth.user()!.phone).toBe('456');
  });
  it('PATCH validates responses before accepting public user data', () => {
    login();
    for (const value of [null, {}, { ok: false, user }, { ok: true, user: { ...user, id: 'b' } },
      { ok: true, user: { firstName: 'Incomplete' } }, { ok: true, user: { ...user, role: 'ADMIN' } }]) {
      let status = 0;
      auth.updateMe({ phone: '456' }).subscribe({ error: error => status = error.status });
      http.expectOne(api + '/auth/me').flush(value);
      expect(status).toBe(502); expect(auth.user()).toEqual(user);
    }
  });
  it('blocks competing writes and reads until the current PATCH finishes', () => {
    login(); auth.updateMe({ phone: '1' }).subscribe();
    const pending = http.expectOne(api + '/auth/me');
    for (const operation of [auth.updateMe({ phone: '2' }), auth.getMe()]) {
      let status = 0; operation.subscribe({ error: error => status = error.status });
      expect(status).toBe(409); http.expectNone(api + '/auth/me');
    }
    pending.flush({ ok: true, user });
    auth.getMe().subscribe(); http.expectOne(api + '/auth/me').flush({ ok: true, user });
  });
  it('discards a GET started before PATCH even when its response arrives after the save', () => {
    login(); let oldEmitted = false;
    auth.getMe().subscribe(() => oldEmitted = true);
    const old = http.expectOne(api + '/auth/me');
    auth.updateMe({ firstName: 'Guardada' }).subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, firstName: 'Guardada' } });
    old.flush({ ok: true, user });
    expect(oldEmitted).toBe(false); expect(auth.user()!.firstName).toBe('Guardada');
  });
  it('invalidates previous reads while a write is pending and after failed writes too', () => {
    login();
    auth.getMe().subscribe(() => { throw Error('Stale read emitted'); });
    const old = http.expectOne(api + '/auth/me');
    auth.updateMe({ phone: '1' }).subscribe({ error: () => {} });
    const write = http.expectOne(api + '/auth/me');
    old.flush({ ok: true, user: { ...user, firstName: 'Vieja' } });
    write.flush({}, { status: 503, statusText: 'Unavailable' });
    expect(auth.user()).toEqual(user);
    auth.getMe().subscribe(); http.expectOne(api + '/auth/me').flush({ ok: true, user });
  });
  for (const finish of ['response', 'cancel', 'error']) {
    it('an old PATCH ' + finish + ' cannot release a newer session write lock or emit success', () => {
      login(); let emitted = false;
      const sub = auth.updateMe({ firstName: 'Vieja' }).subscribe({ next: () => emitted = true, error: () => {} });
      const old = http.expectOne(api + '/auth/me');
      auth.logout(); login({ token: 'new-token' });
      auth.updateMe({ firstName: 'Nueva' }).subscribe();
      const current = http.expectOne(api + '/auth/me');
      if (finish === 'cancel') sub.unsubscribe();
      else if (finish === 'error') old.flush({}, { status: 503, statusText: 'Unavailable' });
      else old.flush({ ok: true, user: { ...user, firstName: 'Vieja' } });
      let status = 0;
      auth.updateMe({ phone: 'competing' }).subscribe({ error: error => status = error.status });
      expect(status).toBe(409); expect(emitted).toBe(false);
      current.flush({ ok: true, user: { ...user, firstName: 'Nueva' } });
      expect(auth.user()!.firstName).toBe('Nueva');
    });
  }
  it('cancellation releases its own lock and a subsequent GET reconciles server information', () => {
    login();
    const sub = auth.updateMe({ phone: '1' }).subscribe();
    const pending = http.expectOne(api + '/auth/me'); sub.unsubscribe();
    expect(pending.cancelled).toBe(true);
    auth.getMe().subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, phone: '1' } });
    expect(auth.user()!.phone).toBe('1');
  });
  it('rejects unauthenticated PATCH and discards updates after effective expiration', () => {
    let status = 0;
    auth.updateMe({ phone: '1' }).subscribe({ error: error => status = error.status });
    expect(status).toBe(401); http.expectNone(api + '/auth/me');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    login({ expiresIn: 1 }); let emitted = false;
    auth.updateMe({ phone: '1' }).subscribe(() => emitted = true);
    const pending = http.expectOne(api + '/auth/me');
    vi.advanceTimersByTime(1001); pending.flush({ ok: true, user });
    expect(auth.user()).toBeNull(); expect(emitted).toBe(false);
  });

  const changed = { ok: true, msg: 'Credenciales actualizadas correctamente. Inicia sesión nuevamente.' };
  const emailInput = { newEmail: ' NUEVA@EXAMPLE.COM ', currentPassword: '  Nibiru 🔭 demo ' };
  const passwordInput = { currentPassword: '  Nibiru 🔭 demo ', newPassword: ' Nueva 🔭 123 ', confirmPassword: ' Nueva 🔭 123 ' };
  for (const kind of ['email', 'password'] as const) {
    it(kind + ' sends an exact deferred PATCH and ends only its confirmed session', () => {
      login(); const before = auth.authenticationSnapshot()!;
      const cart = TestBed.inject(CartService); cart.addProduct('111111111111111111111111', 2);
      const operation = kind === 'email' ? auth.changeEmail(emailInput) : auth.changePassword(passwordInput);
      http.expectNone(api + '/auth/me/' + kind); operation.subscribe();
      const req = http.expectOne(api + '/auth/me/' + kind);
      expect(req.request.method).toBe('PATCH');
      expect(req.request.body).toEqual(kind === 'email' ? { ...emailInput, newEmail: 'nueva@example.com' } : passwordInput);
      expect(auth.authenticationSnapshot()).toEqual(before);
      req.flush(changed);
      expect(auth.user()).toBeNull(); expect(cart.totalQuantity()).toBe(0);
      expect(auth.sessionEnd()).toEqual({ reason: 'credentials-changed', generation: before.generation });
      expect(auth.consumeSessionEnd(before.generation + 1)).toBeNull();
      expect(auth.consumeSessionEnd(before.generation)).toBe('credentials-changed');
      expect(auth.consumeSessionEnd(before.generation)).toBeNull();
      login(); expect(auth.sessionEnd()).toBeNull();
    });
    it(kind + ' rejects malformed responses without logout and releases the lock', () => {
      login();
      for (const value of [null, {}, { ok: false, msg: 'No' }, { ok: true }, { ok: true, msg: '' }, { ok: true, msg: 42 }]) {
        let status = 0;
        const operation = kind === 'email' ? auth.changeEmail(emailInput) : auth.changePassword(passwordInput);
        operation.subscribe({ error: error => status = error.status });
        http.expectOne(api + '/auth/me/' + kind).flush(value);
        expect(status).toBe(502); expect(auth.user()).toEqual(user); expect(auth.sessionEnd()).toBeNull();
      }
    });
    it(kind + ' preserves session after 403/409 and never retries', () => {
      login();
      for (const status of [400, 403, 409, 413, 429, 500, 503, 0]) {
        const operation = kind === 'email' ? auth.changeEmail(emailInput) : auth.changePassword(passwordInput);
        operation.subscribe({ error: () => {} });
        const req = http.expectOne(api + '/auth/me/' + kind);
        if (status === 0) req.error(new ProgressEvent('error')); else req.flush({}, { status, statusText: 'Error' });
        expect(auth.user()).toEqual(user); expect(auth.sessionEnd()).toBeNull(); http.expectNone(() => true);
      }
    });
  }
  it('rejects runtime credential fields, unchanged values and Unicode violations without HTTP', () => {
    login();
    for (const input of [null, {}, { ...emailInput, id: 'b' }, { ...emailInput, newEmail: user.email.toUpperCase() },
      { ...emailInput, newEmail: 'invalid' }, { ...emailInput, currentPassword: '' }, { ...emailInput, currentPassword: '🔭'.repeat(129) }]) {
      let status = 0; auth.changeEmail(input as never).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    for (const input of [null, {}, { ...passwordInput, role: 'ADMIN_ROLE' }, { ...passwordInput, newPassword: '🔭'.repeat(7) },
      { ...passwordInput, newPassword: '🔭'.repeat(21) }, { ...passwordInput, currentPassword: 123 },
      { ...passwordInput, confirmPassword: 'other' },
      { currentPassword: 'abcdefgh', newPassword: 'abcdefgh', confirmPassword: 'abcdefgh' }]) {
      let status = 0; auth.changePassword(input as never).subscribe({ error: error => status = error.status }); expect(status).toBe(400);
    }
    http.expectNone(() => true);
  });
  it('shares the write lock between credentials, personal changes and reads, including cancellation', () => {
    login();
    const sub = auth.changeEmail(emailInput).subscribe();
    const pending = http.expectOne(api + '/auth/me/email');
    const competing: Observable<unknown>[] = [auth.changePassword(passwordInput), auth.changeEmail(emailInput), auth.updateMe({ phone: '1' }), auth.getMe()];
    for (const operation of competing) {
      let status = 0; operation.subscribe({ error: error => status = error.status }); expect(status).toBe(409);
    }
    sub.unsubscribe(); expect(pending.cancelled).toBe(true);
    auth.updateMe({ phone: '2' }).subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, phone: '2' } });
    auth.changePassword(passwordInput).subscribe();
    http.expectOne(api + '/auth/me/password').flush(changed);
    expect(auth.user()).toBeNull();
  });
  for (const finish of ['success', 'error', 'cancel']) {
    it('old credential ' + finish + ' cannot end a new session or unlock its operation', () => {
      login(); let emitted = false;
      const sub = auth.changeEmail(emailInput).subscribe({ next: () => emitted = true, error: () => {} });
      const old = http.expectOne(api + '/auth/me/email');
      auth.logout(); login({ token: 'new' });
      auth.changePassword(passwordInput).subscribe();
      const current = http.expectOne(api + '/auth/me/password');
      if (finish === 'cancel') sub.unsubscribe();
      else if (finish === 'error') old.flush({}, { status: 403, statusText: 'Forbidden' }); else old.flush(changed);
      expect(emitted).toBe(false); expect(auth.sessionEnd()).toBeNull();
      let status = 0; auth.getMe().subscribe({ error: error => status = error.status }); expect(status).toBe(409);
      current.flush(changed); expect(auth.sessionEnd()!.reason).toBe('credentials-changed');
    });
  }
  it('invalidates older profile reads and distinguishes normal session-end reasons', () => {
    login(); const generation = auth.authenticationSnapshot()!.generation;
    auth.getMe().subscribe(() => { throw Error('Stale read'); });
    const old = http.expectOne(api + '/auth/me');
    const sub = auth.changeEmail(emailInput).subscribe();
    http.expectOne(api + '/auth/me/email'); sub.unsubscribe();
    old.flush({ ok: true, user: { ...user, firstName: 'Vieja' } });
    expect(auth.user()).toEqual(user);
    auth.invalidateIfCurrent(generation);
    expect(auth.sessionEnd()!.reason).toBe('unauthorized');
    login(); auth.logout(); expect(auth.sessionEnd()!.reason).toBe('logout');
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    login({ expiresIn: 1 }); vi.advanceTimersByTime(1001);
    expect(auth.sessionEnd()!.reason).toBe('expired');
  });

  it('keeps credentials transient without storage or console output', () => {
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const log = vi.spyOn(console, 'log'), error = vi.spyOn(console, 'error');
    try {
      login();
      auth.changeEmail(emailInput).subscribe({ error: () => {} });
      http.expectOne(api + '/auth/me/email').flush({}, { status: 403, statusText: 'Forbidden' });
      auth.changePassword(passwordInput).subscribe();
      http.expectOne(api + '/auth/me/password').flush(changed);
      expect(storage).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
      expect(JSON.stringify(auth.sessionEnd())).not.toContain(passwordInput.currentPassword);
    } finally { storage.mockRestore(); log.mockRestore(); error.mockRestore(); }
  });
  it('preserves the current guest selection on failed login and adopts its current quantities on client confirmation', () => {
    const cart = TestBed.inject(CartService), id = '1'.repeat(24);
    cart.addProduct(id, 2); auth.login(credentials).subscribe({ error: () => {} });
    http.expectOne(api + '/auth/login').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(cart.totalQuantity()).toBe(2);
    auth.login(credentials).subscribe(); const pending = http.expectOne(api + '/auth/login');
    cart.increaseQuantity(id); const selection = cart.items(); pending.flush(response());
    expect(cart.items()).toBe(selection); expect(cart.totalQuantity()).toBe(3);
  });
  it('clears guest selection on admin login and client selection on a confirmed role change', () => {
    const cart = TestBed.inject(CartService), id = '1'.repeat(24);
    cart.addProduct(id, 2); login({ user: { ...user, role: 'ADMIN_ROLE' } });
    expect(cart.items()).toEqual([]); expect(cart.addProduct(id)).toBe(false);
    login(); cart.addProduct(id, 3); auth.getMe().subscribe();
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'ADMIN_ROLE' } });
    expect(cart.items()).toEqual([]); expect(cart.canPurchase()).toBe(false);
  });
  it('never adopts stale guest login replies after logout, another account or a newer attempt', () => {
    const cart = TestBed.inject(CartService), id = '1'.repeat(24);
    cart.addProduct(id, 2); auth.login(credentials).subscribe(); const old = http.expectOne(api + '/auth/login');
    auth.logout(); cart.addProduct(id, 4); login({ user: { ...user, id: 'b' } });
    old.flush(response()); expect(auth.user()?.id).toBe('b'); expect(cart.totalQuantity()).toBe(4);
    auth.login(credentials).subscribe(); const before = http.expectOne(api + '/auth/login');
    login({ user: { ...user, id: 'c' } }); cart.addProduct(id, 1); before.flush(response());
    expect(auth.user()?.id).toBe('c'); expect(cart.totalQuantity()).toBe(1);
  });
  it('clears expired or revoked session selections and never revives them on a delayed login', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const cart = TestBed.inject(CartService), id = '1'.repeat(24);
    login({ expiresIn: 1 }); cart.addProduct(id, 2);
    auth.login(credentials).subscribe(); const pending = http.expectOne(api + '/auth/login');
    vi.setSystemTime(Date.now() + 2000); pending.flush(response());
    expect(auth.user()).toBeNull(); expect(cart.items()).toEqual([]);
    cart.addProduct(id, 3); login(); const session = auth.authenticationSnapshot()!;
    auth.invalidateIfCurrent(session.generation); expect(cart.items()).toEqual([]);
    cart.addProduct(id, 4); auth.invalidateIfCurrent(session.generation); expect(cart.totalQuantity()).toBe(4);
  });
});
