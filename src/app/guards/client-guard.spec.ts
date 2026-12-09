import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EMPTY, firstValueFrom, isObservable } from 'rxjs';
import { vi } from 'vitest';
import { clientGuard } from './client-guard';
import { AuthService } from '../services/auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';

describe('ClientGuard', () => {
  let http: HttpTestingController, auth: AuthService, router: Router;
  const api = environment.apiUrl, user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); router = TestBed.inject(Router);
  });
  afterEach(() => { http.verify(); vi.useRealTimers(); vi.restoreAllMocks(); });
  function login(role = 'CLIENT_ROLE', token = 'demo', expiresIn = 1800) {
    auth.login({ email: user.email, password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token, expiresIn, user: { ...user, role } });
  }
  const serialize = (v: unknown) => router.serializeUrl(v as UrlTree);
  function run() {
    const value = TestBed.runInInjectionContext(() => clientGuard({} as ActivatedRouteSnapshot, { url: '/checkout' } as RouterStateSnapshot));
    return isObservable(value) ? firstValueFrom(value) : Promise.resolve(value);
  }
  function runOrders(data: any = { clientDestination: 'orders' }) {
    const value = TestBed.runInInjectionContext(() => clientGuard({ data } as ActivatedRouteSnapshot, { url: '/mis-pedidos' } as RouterStateSnapshot));
    return isObservable(value) ? firstValueFrom(value) : Promise.resolve(value);
  }
  it('Mis pedidos conserva retorno y destinos internos seguros', async () => {
    expect(serialize(await runOrders())).toBe('/login?returnUrl=%2Fmis-pedidos');
    expect(serialize(await runOrders({ clientDestination: 'https://evil.example' }))).toBe('/login?returnUrl=%2Fcheckout');
  });
  it('Mis pedidos permite cliente comprobado', async () => { login(); const pending = runOrders(); http.expectOne(api + '/auth/me').flush({ ok: true, user }); expect(await pending).toBe(true); });
  it('Mis pedidos envía fallo temporal a Mi cuenta sin perder rol', async () => { login(); const pending = runOrders(); http.expectOne(api + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' }); expect(serialize(await pending)).toBe('/mi-cuenta?ordersUnavailable=1'); expect(auth.role()).toBe('CLIENT_ROLE'); });
  it('Mis pedidos excluye administradores', async () => { login('ADMIN_ROLE'); const pending = runOrders(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'ADMIN_ROLE' } }); expect(serialize(await pending)).toBe('/home'); });
  it('visitante vuelve al destino exacto después del Login', async () => {
    expect(serialize(await run())).toBe('/login?returnUrl=%2Fcheckout'); http.expectNone(api + '/auth/me');
  });
  it('solo admite clientes después de verificar /me', async () => {
    login(); const pending = run(), request = http.expectOne(api + '/auth/me');
    expect(request.request.headers.get('Authorization')).toBe('Bearer demo'); request.flush({ ok: true, user }); expect(await pending).toBe(true);
  });
  it('administrador va a Home conservando la sesión', async () => {
    login('ADMIN_ROLE'); const pending = run(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'ADMIN_ROLE' } });
    expect(serialize(await pending)).toBe('/home'); expect(auth.isAuthenticated()).toBe(true);
  });
  it('no confía en un rol cliente anterior', async () => {
    login(); const pending = run(); http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role: 'ADMIN_ROLE' } }); expect(serialize(await pending)).toBe('/home');
  });
  it('401 limpia la sesión vigente', async () => {
    login(); const pending = run(); http.expectOne(api + '/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(serialize(await pending)).toBe('/login?returnUrl=%2Fcheckout'); expect(auth.user()).toBeNull();
  });
  for (const status of [0, 403, 409, 503]) it('deniega temporalmente sin inventar cambio de rol: ' + status, async () => {
    login(); const pending = run(), request = http.expectOne(api + '/auth/me');
    if (status === 0) request.error(new ProgressEvent('error')); else request.flush({}, { status, statusText: 'Error' });
    expect(serialize(await pending)).toBe('/carrito?checkoutUnavailable=1'); expect(auth.role()).toBe('CLIENT_ROLE');
  });
  it('descarta respuesta y 401 de sesiones anteriores', async () => {
    for (const error of [false, true]) {
      login(); const pending = run(), old = http.expectOne(api + '/auth/me'); login('CLIENT_ROLE', 'new');
      if (error) old.flush({}, { status: 401, statusText: 'Unauthorized' }); else old.flush({ ok: true, user });
      expect(serialize(await pending)).toBe('/home'); expect(auth.authenticationSnapshot()!.token).toBe('new');
    }
  });
  it('resultado vacío termina denegado', async () => {
    login(); vi.spyOn(auth, 'getMe').mockReturnValue(EMPTY); expect(serialize(await run())).toBe('/carrito?checkoutUnavailable=1');
  });
  it('timeout cancela sin cerrar sesión', async () => {
    vi.useFakeTimers(); login(); const pending = run(), request = http.expectOne(api + '/auth/me'); await vi.advanceTimersByTimeAsync(10001);
    expect(serialize(await pending)).toBe('/carrito?checkoutUnavailable=1'); expect(request.cancelled).toBe(true); expect(auth.isAuthenticated()).toBe(true);
  });
  it('comprueba expiración antes de emitir /me', async () => {
    vi.useFakeTimers(); login('CLIENT_ROLE', 'demo', 1); vi.setSystemTime(Date.now() + 2000);
    expect(serialize(await run())).toBe('/login?returnUrl=%2Fcheckout'); http.expectNone(api + '/auth/me');
  });
});
