import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { ProfilePage } from './profile-page';
import { Header } from '../../components/header/header';
import { AuthService } from '../../services/auth.service';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
import { routes } from '../../app.routes';

describe('ProfilePage', () => {
  const user = { id: 'private-id', firstName: 'Ana', lastName: 'Demo', email: 'ana@example.com', phone: '123', role: 'CLIENT_ROLE' };
  let http: HttpTestingController, auth: AuthService;
  const me = () => http.expectOne(environment.apiUrl + '/auth/me');
  function login(changes = {}) {
    auth.login({ email: user.email, password: 'private-password' }).subscribe();
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'private-token', expiresIn: 1800, user, ...changes });
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter(routes),
      provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login();
  });
  afterEach(() => { http.verify(); vi.useRealTimers(); });
  async function open() {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/mi-cuenta', ProfilePage);
    return { harness, page };
  }
  it('loads once, blocks simultaneous refresh, updates shared data and renders safe semantic fields', async () => {
    const { harness, page } = await open();
    const deadline = auth.authenticationSnapshot()!.expiresAt;
    expect(page.loading()).toBe(true);
    expect(harness.routeNativeElement!.querySelector('[aria-busy="true"]')).toBeTruthy();
    page.refresh();
    const request = me();
    expect(request.request.headers.get('Authorization')).toBe('Bearer private-token');
    request.flush({ ok: true, user: { ...user, firstName: 'Actualizada', role: 'ADMIN_ROLE' } });
    await harness.fixture.whenStable();
    expect(auth.user()!.firstName).toBe('Actualizada');
    expect(auth.authenticationSnapshot()!.expiresAt).toBe(deadline);
    expect(page.accountType()).toBe('Administrador');
    expect(harness.routeNativeElement!.querySelectorAll('dt').length).toBe(5);
    const text = harness.routeNativeElement!.textContent!;
    for (const secret of ['private-token', 'private-password', 'private-id', 'passwordHash', 'JWT_SECRET']) expect(text).not.toContain(secret);
    (harness.routeNativeElement!.querySelector('button') as HTMLButtonElement).click();
    me().flush({ ok: true, user });
    await harness.fixture.whenStable();
    expect(page.loading()).toBe(false);
    expect(page.accountType()).toBe('Cliente');
  });
  for (const status of [503, 0, 500]) {
    it('keeps the session and labels last available data after error ' + status, async () => {
      const { harness, page } = await open();
      const request = me();
      if (status === 0) request.error(new ProgressEvent('error'));
      else request.flush({}, { status, statusText: 'Error' });
      await harness.fixture.whenStable();
      expect(auth.isAuthenticated()).toBe(true);
      expect(page.loading()).toBe(false);
      expect(page.error()).not.toBe('');
      expect(harness.routeNativeElement!.querySelector('.last-known')).toBeTruthy();
      expect(page.error()).not.toContain('contraseña incorrectos');
      page.refresh(); me().flush({ ok: true, user });
      await harness.fixture.whenStable();
      expect(page.error()).toBe('');
    });
  }
  it('removes personal data and redirects on a matching 401', async () => {
    const { harness } = await open();
    me().flush({}, { status: 401, statusText: 'Unauthorized' });
    await harness.fixture.whenStable();
    expect(auth.user()).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
    expect(harness.routeNativeElement!.querySelector('dl')).toBeNull();
  });
  it('redirects on local expiration while the page is open', async () => {
    const { harness } = await open(); me().flush({ ok: true, user });
    vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1);
    window.dispatchEvent(new Event('focus'));
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
    expect(harness.routeNativeElement!.querySelector('dl')).toBeNull();
    vi.restoreAllMocks();
  });
  it('gives explicit Header logout to Home priority over the reactive redirect', async () => {
    const { harness } = await open(); me().flush({ ok: true, user });
    const fixture = TestBed.createComponent(Header); await fixture.whenStable();
    const link = fixture.nativeElement.querySelector('.account-name') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/mi-cuenta');
    (fixture.nativeElement.querySelector('.logout') as HTMLButtonElement).click();
    await harness.fixture.whenStable(); await fixture.whenStable();
    expect(auth.user()).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/home');
    await harness.navigateByUrl('/mi-cuenta');
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
  });
  it('cancels HTTP on leaving and ignores replies from an earlier session', async () => {
    const { harness } = await open();
    const stale = me();
    login({ token: 'new-token', user: { ...user, id: 'other-user', firstName: 'Nueva' } });
    stale.flush({ ok: true, user });
    expect(auth.user()!.firstName).toBe('Nueva');
    const page = harness.routeDebugElement!.componentInstance as ProfilePage;
    page.refresh();
    const pending = me();
    await harness.navigateByUrl('/menu');
    expect(pending.cancelled).toBe(true);
    expect(auth.user()!.firstName).toBe('Nueva');
  });
});
