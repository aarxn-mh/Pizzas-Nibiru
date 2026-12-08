import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EMPTY, firstValueFrom, isObservable } from 'rxjs';
import { vi } from 'vitest';
import { adminGuard } from './admin-guard';
import { AuthService } from '../services/auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';

describe('adminGuard', () => {
  let auth: AuthService, http: HttpTestingController, router: Router;
  const api = environment.apiUrl;
  const user = { id: '0123456789abcdef01234567', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' as const };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    auth = TestBed.inject(AuthService); http = TestBed.inject(HttpTestingController); router = TestBed.inject(Router);
  });
  afterEach(() => { http.verify(); vi.useRealTimers(); vi.restoreAllMocks(); });
  function login(role = 'ADMIN_ROLE', token = 'demo', expiresIn = 1800) {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, user: { ...user, role }, token, expiresIn });
  }
  async function run() {
    const value = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot));
    return isObservable(value) ? firstValueFrom(value) : await value;
  }
  const url = (value: unknown) => router.serializeUrl(value as UrlTree);
  it('redirects visitors to Login with the exact administrative return', async () => {
    expect(url(await run())).toBe('/login?returnUrl=%2Fadmin%2Fcategorias'); http.expectNone(() => true);
  });
  it('checks expiry before requesting /me', async () => {
    vi.useFakeTimers(); login('ADMIN_ROLE', 'demo', 1); vi.setSystemTime(Date.now() + 2000);
    expect(url(await run())).toContain('/login?returnUrl='); http.expectNone(api + '/auth/me');
  });
  it('allows an administrator only after the current /me response', async () => {
    login('CLIENT_ROLE'); const result = run();
    const request = http.expectOne(api + '/auth/me'); expect(request.request.headers.get('Authorization')).toBe('Bearer demo');
    request.flush({ ok: true, user }); expect(await result).toBe(true); expect(auth.role()).toBe('ADMIN_ROLE');
  });
  it('denies a cached administrator when MongoDB now reports a client', async () => {
    login(); const result = run(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'CLIENT_ROLE' } });
    expect(url(await result)).toBe('/home'); expect(auth.user()).not.toBeNull();
  });
  it('a current 401 invalidates the matching session and redirects to Login', async () => {
    login(); const result = run(); http.expectOne(api + '/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(url(await result)).toContain('/login?returnUrl='); expect(auth.user()).toBeNull();
  });
  for (const status of [403, 409, 503]) it('denies safely for ' + status + ' without logout and explains why', async () => {
    login(); const result = run(); http.expectOne(api + '/auth/me').flush({}, { status, statusText: 'Error' });
    expect(url(await result)).toBe('/home'); expect(auth.user()).not.toBeNull(); expect(auth.notice()).toContain('verificar los permisos');
  });
  it('network failure denies access without inventing a verified role', async () => {
    login(); const result = run(); http.expectOne(api + '/auth/me').error(new ProgressEvent('error'));
    expect(url(await result)).toBe('/home'); expect(auth.user()).not.toBeNull();
  });
  it('an obsolete successful response completes without granting access', async () => {
    login(); const result = run(); const old = http.expectOne(api + '/auth/me'); login('ADMIN_ROLE', 'new');
    old.flush({ ok: true, user }); expect(url(await result)).toBe('/home'); expect(auth.authenticationSnapshot()!.token).toBe('new');
  });
  it('an old 401 cannot end a replacement session', async () => {
    login(); const result = run(); const old = http.expectOne(api + '/auth/me'); login('ADMIN_ROLE', 'new');
    old.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(url(await result)).toBe('/home'); expect(auth.authenticationSnapshot()!.token).toBe('new');
  });
  it('a discarded EMPTY result does not leave Router waiting', async () => {
    login(); vi.spyOn(auth, 'getMe').mockReturnValue(EMPTY);
    expect(url(await run())).toBe('/home'); expect(auth.notice()).toContain('verificar');
  });
  it('a stalled verification times out and remains denied without logout', async () => {
    vi.useFakeTimers(); login(); const result = run(); const request = http.expectOne(api + '/auth/me');
    await vi.advanceTimersByTimeAsync(10001);
    expect(url(await result)).toBe('/home'); expect(request.cancelled).toBe(true); expect(auth.user()).not.toBeNull();
  });
  for (const target of ['/admin/categorias', '/admin/productos', '/admin/usuarios', '/admin/cupones']) it('preserves exact requested administrative destination ' + target, async () => {
    const value = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, { url: target } as RouterStateSnapshot));
    expect(url(await value)).toBe('/login?returnUrl=' + encodeURIComponent(target));
  });
  for (const target of ['https://evil.example', '//evil.example', '/admin/productos?x=1', '/admin/productos/', '/admin/productos#x']) it('never returns manipulated destination ' + target, async () => {
    const value = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, { url: target } as RouterStateSnapshot));
    expect(url(await value)).toBe('/login?returnUrl=%2Fadmin%2Fcategorias');
  });
  it('verifies live /me for products and denies a stale administrator role', async () => {
    login();
    const result = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, { url: '/admin/productos' } as RouterStateSnapshot));
    const pending = isObservable(result) ? firstValueFrom(result) : Promise.resolve(result);
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'CLIENT_ROLE' } });
    expect(url(await pending)).toBe('/home'); expect(auth.user()?.role).toBe('CLIENT_ROLE');
  });


  it('preserves the exact users return for visitors', () => {
    const result = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, { url: '/admin/usuarios' } as RouterStateSnapshot));
    expect(url(result)).toBe('/login?returnUrl=%2Fadmin%2Fusuarios');
  });
  for (const role of ['ADMIN_ROLE', 'CLIENT_ROLE']) it('verifies /me for the users route and confirmed role ' + role, async () => {
    login(); const result = TestBed.runInInjectionContext(() => adminGuard({} as ActivatedRouteSnapshot, { url: '/admin/usuarios' } as RouterStateSnapshot));
    const value = isObservable(result) ? firstValueFrom(result) : Promise.resolve(result);
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role } });
    if (role === 'ADMIN_ROLE') expect(await value).toBe(true); else expect(url(await value)).toBe('/home');
  });

});
