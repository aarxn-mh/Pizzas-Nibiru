
import { computed, signal } from '@angular/core';
import { of } from 'rxjs';
import { ProductService } from '../../services/product';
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
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { CartService } from '../../services/cart';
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
    TestBed.configureTestingModule({ providers: [catalogForAccountTests, provideRouter(routes),
      provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); login();
  });
  afterEach(() => { http.verify(); vi.useRealTimers(); });
  async function open() {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl('/mi-cuenta', ProfilePage);
    return { harness, page };
  }
  it('actualiza el aviso de Mis pedidos al reutilizar Mi cuenta', async () => {
    const { harness } = await open(); me().flush({ ok: true, user }); await harness.fixture.whenStable();
    await harness.navigateByUrl('/mi-cuenta?ordersUnavailable=1', ProfilePage); await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.textContent).toContain('No fue posible comprobar el acceso a Mis pedidos');
  });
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

  it('initializes a pristine draft, blocks edit during refresh and cancels without requests', async () => {
    const { harness, page } = await open();
    page.startEditing(); expect(page.editing()).toBe(false);
    me().flush({ ok: true, user });
    page.startEditing(); await harness.fixture.whenStable();
    expect(page.form.getRawValue()).toEqual({ firstName: user.firstName, lastName: user.lastName, phone: user.phone });
    expect(page.form.pristine).toBe(true); expect(page.form.untouched).toBe(true);
    expect(harness.routeNativeElement!.querySelector('[formControlName="email"]')).toBeNull();
    page.form.controls.firstName.setValue('Borrador');
    expect(auth.user()!.firstName).toBe('Ana');
    page.refresh(); http.expectNone(environment.apiUrl + '/auth/me');
    page.cancelEditing(); expect(page.editing()).toBe(false);
    expect(page.form.getRawValue()).toEqual({ firstName: '', lastName: '', phone: '' });
    expect(auth.user()!.firstName).toBe('Ana'); http.expectNone(environment.apiUrl + '/auth/me');
  });
  it('validates required trimmed fields accessibly and focuses the first invalid input', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startEditing(); await harness.fixture.whenStable();
    page.form.setValue({ firstName: ' ', lastName: '', phone: '\t' }); page.save();
    await harness.fixture.whenStable();
    expect(page.form.invalid).toBe(true);
    expect(harness.routeNativeElement!.querySelectorAll('.field-error').length).toBe(3);
    expect(document.activeElement).toBe(harness.routeNativeElement!.querySelector('#profile-firstName'));
    expect(harness.routeNativeElement!.querySelector('#profile-firstName')!.getAttribute('aria-describedby')).toBe('profile-firstName-error');
    http.expectNone(environment.apiUrl + '/auth/me');
  });
  it('saves once, blocks conflicting actions, preserves session/cart and updates Header without reload', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    const header = TestBed.createComponent(Header); await header.whenStable();
    const cart = TestBed.inject(CartService); cart.addProduct('111111111111111111111111', 2);
    const before = auth.authenticationSnapshot()!;
    page.startEditing(); page.form.setValue({ firstName: ' Nueva ', lastName: ' Persona ', phone: ' libre ' });
    page.save(); page.save(); page.refresh(); page.cancelEditing();
    await harness.fixture.whenStable();
    expect(page.editing()).toBe(true); expect(page.submitting()).toBe(true); expect(page.form.disabled).toBe(true);
    expect((harness.routeNativeElement!.querySelector('.cancel-button') as HTMLButtonElement).disabled).toBe(true);
    expect(auth.user()!.firstName).toBe('Ana');
    const req = me(); expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ firstName: 'Nueva', lastName: 'Persona', phone: 'libre' });
    expect(req.request.headers.get('Authorization')).toBe('Bearer private-token');
    const updated = { ...user, firstName: 'Confirmada', lastName: 'Persona', phone: 'libre' };
    req.flush({ ok: true, user: updated });
    await harness.fixture.whenStable(); await header.whenStable();
    expect(page.editing()).toBe(false); expect(page.submitting()).toBe(false);
    expect(page.feedback()).toBe('Información actualizada correctamente.');
    expect(harness.routeNativeElement!.textContent).toContain('Confirmada');
    expect(header.nativeElement.querySelector('.account-user').textContent).toBe('Confirmada');
    expect(auth.authenticationSnapshot()).toEqual({ ...before, user: updated });
    expect(cart.totalQuantity()).toBe(2);
  });
  for (const status of [0, 400, 413, 429, 500, 503]) {
    it('keeps the draft on PATCH error ' + status + ' and permits manual retry', async () => {
      const { harness, page } = await open(); me().flush({ ok: true, user });
      page.startEditing();
      const draft = { firstName: 'Borrador', lastName: 'Persona', phone: 'libre' };
      page.form.setValue(draft); page.save();
      const req = me();
      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({ msg: 'sensitive' }, { status, statusText: 'Error' });
      await harness.fixture.whenStable();
      expect(page.editing()).toBe(true); expect(page.submitting()).toBe(false); expect(page.form.enabled).toBe(true);
      expect(page.form.getRawValue()).toEqual(draft); expect(auth.user()).toEqual(user);
      expect(page.error()).not.toContain('contraseña'); expect(page.error()).not.toContain('sensitive');
      page.save(); me().flush({ ok: true, user: { ...user, ...draft } });
      await harness.fixture.whenStable(); expect(page.editing()).toBe(false);
    });
  }
  it('discards editing data and removes the form on expiration or a matching PATCH 401', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startEditing(); page.form.controls.firstName.setValue('Borrador'); page.save();
    me().flush({}, { status: 401, statusText: 'Unauthorized' });
    await harness.fixture.whenStable();
    expect(page.form.getRawValue()).toEqual({ firstName: '', lastName: '', phone: '' });
    expect(harness.routeNativeElement!.querySelector('.profile-form')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
  });
  it('cancels a pending save on navigation and does not show a false success after session replacement', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startEditing(); page.save();
    const old = me();
    login({ token: 'new-token', user: { ...user, id: 'b', firstName: 'Otra' } });
    old.flush({ ok: true, user });
    await harness.fixture.whenStable();
    expect(page.feedback()).toBe(''); expect(page.editing()).toBe(false);
    page.startEditing(); page.save();
    const pending = me();
    await harness.navigateByUrl('/menu'); expect(pending.cancelled).toBe(true);
    auth.getMe().subscribe(); me().flush({ ok: true, user: { ...user, id: 'b', firstName: 'Otra' } });
  });

  it('discards an unsaved draft on effective expiration while editing', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startEditing(); page.form.controls.firstName.setValue('No conservar');
    const time = vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1);
    try {
      window.dispatchEvent(new Event('focus')); await harness.fixture.whenStable();
      expect(page.form.getRawValue()).toEqual({ firstName: '', lastName: '', phone: '' });
      expect(harness.routeNativeElement!.querySelector('.profile-form')).toBeNull();
      expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
    } finally { time.mockRestore(); }
  });

  const emailDraft = { newEmail: ' NUEVA@EXAMPLE.COM ', currentPassword: ' Actual 🔭 123 ' };
  const passwordDraft = { currentPassword: ' Actual 🔭 123 ', newPassword: ' Nueva 🔭 123 ', confirmPassword: ' Nueva 🔭 123 ' };
  const credentialsChanged = { ok: true, msg: 'Credenciales actualizadas correctamente. Inicia sesión nuevamente.' };
  it('keeps the three editors mutually exclusive and cancels without sending credentials', async () => {
    const { harness, page } = await open(); page.startSecurity('email'); expect(page.mode()).toBe('view');
    me().flush({ ok: true, user });
    page.startEditing(); page.startSecurity('email'); expect(page.mode()).toBe('personal');
    page.cancelEditing(); page.startSecurity('email'); page.emailForm.setValue(emailDraft);
    page.startSecurity('password'); page.startEditing(); expect(page.mode()).toBe('email');
    page.cancelEditing(); expect(page.emailForm.getRawValue()).toEqual({ newEmail: '', currentPassword: '' });
    page.startSecurity('password'); page.passwordForm.setValue(passwordDraft);
    page.cancelEditing(); expect(page.passwordForm.getRawValue()).toEqual({ currentPassword: '', newPassword: '', confirmPassword: '' });
    await harness.fixture.whenStable(); http.expectNone(() => true);
  });
  it('validates current email, Unicode lengths, confirmation and unchanged password with focus', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startSecurity('email'); await harness.fixture.whenStable();
    page.emailForm.setValue({ newEmail: ' ANA@EXAMPLE.COM ', currentPassword: '' }); page.saveCredentials('email');
    await harness.fixture.whenStable();
    expect(page.emailForm.controls.newEmail.hasError('sameEmail')).toBe(true);
    expect(document.activeElement!.id).toBe('email-newEmail');
    page.cancelEditing(); page.startSecurity('password'); await harness.fixture.whenStable();
    page.passwordForm.setValue({ currentPassword: 'abcdefgh', newPassword: 'abcdefgh', confirmPassword: 'abcdefgh' });
    page.saveCredentials('password'); await harness.fixture.whenStable();
    expect(page.passwordUnchanged()).toBe(true); expect(document.activeElement!.id).toBe('password-newPassword');
    for (const size of [8, 20]) {
      const value = '🔭'.repeat(size); page.passwordForm.setValue({ currentPassword: 'x', newPassword: value, confirmPassword: value });
      expect(page.passwordForm.valid).toBe(true);
    }
    page.passwordForm.controls.confirmPassword.setValue('Otra'); expect(page.passwordMismatch()).toBe(true);
    page.passwordForm.controls.newPassword.setValue('🔭'.repeat(21)); expect(page.passwordForm.invalid).toBe(true);
    http.expectNone(() => true);
  });
  for (const kind of ['email', 'password'] as const) {
    it(kind + ' success clears secrets/cart and navigates exactly once with a one-time Login message', async () => {
      const { harness, page } = await open(); me().flush({ ok: true, user });
      TestBed.inject(CartService).addProduct('111111111111111111111111', 2);
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');
      page.startSecurity(kind); await harness.fixture.whenStable();
      if (kind === 'email') page.emailForm.setValue(emailDraft); else page.passwordForm.setValue(passwordDraft);
      page.saveCredentials(kind); page.saveCredentials(kind); page.cancelEditing(); page.refresh(); page.startEditing();
      await harness.fixture.whenStable();
      expect(page.submitting()).toBe(true); expect(page.mode()).toBe(kind);
      const form = kind === 'email' ? page.emailForm : page.passwordForm;
      expect(form.disabled).toBe(true);
      expect((harness.routeNativeElement!.querySelector('.security-cancel') as HTMLButtonElement).disabled).toBe(true);
      const request = http.expectOne(environment.apiUrl + '/auth/me/' + kind);
      expect(request.request.body).toEqual(kind === 'email' ? { ...emailDraft, newEmail: 'nueva@example.com' } : passwordDraft);
      request.flush(credentialsChanged); await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
      expect(navigate.mock.calls.filter(call => call[0][0] === '/login').length).toBe(1);
      expect(harness.routeNativeElement!.querySelector('.auth-feedback')!.textContent).toBe(credentialsChanged.msg);
      expect(auth.user()).toBeNull(); expect(auth.sessionEnd()).toBeNull();
      expect(TestBed.inject(CartService).totalQuantity()).toBe(0);
      expect(page.emailForm.controls.currentPassword.value).toBe('');
      expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
      expect(history.state?.credentialsChanged).toBeUndefined();
      navigate.mockRestore();
    });
    for (const status of [400, 403, 409, 413, 429, 500, 503, 0]) {
      it(kind + ' error ' + status + ' preserves auth, clears passwords and does not retry', async () => {
        const { harness, page } = await open(); me().flush({ ok: true, user });
        page.startSecurity(kind);
        if (kind === 'email') page.emailForm.setValue(emailDraft); else page.passwordForm.setValue(passwordDraft);
        page.saveCredentials(kind);
        const req = http.expectOne(environment.apiUrl + '/auth/me/' + kind);
        if (status === 0) req.error(new ProgressEvent('error'));
        else req.flush({ msg: 'internal-sensitive' }, { status, statusText: 'Error', headers: { 'Retry-After': '60' } });
        await harness.fixture.whenStable();
        expect(auth.user()).toEqual(user); expect(page.mode()).toBe(kind); expect(page.submitting()).toBe(false);
        expect(page.securityError()).not.toContain('internal-sensitive');
        expect(page.emailForm.controls.currentPassword.value).toBe('');
        expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
        if (kind === 'email') expect(page.emailForm.controls.newEmail.value).toBe(emailDraft.newEmail);
        expect(page.uncertainResult()).toBe(status === 0 || status >= 500);
        if (status === 429) expect(page.securityError()).toContain('60');
        http.expectNone(() => true);
      });
    }
    it(kind + ' expiry removes the editor and has no credential-change confirmation', async () => {
      const { harness, page } = await open(); me().flush({ ok: true, user });
      page.startSecurity(kind);
      if (kind === 'email') page.emailForm.setValue(emailDraft); else page.passwordForm.setValue(passwordDraft);
      const now = vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1);
      try {
        window.dispatchEvent(new Event('focus')); await harness.fixture.whenStable();
        expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
        expect(harness.routeNativeElement!.textContent).not.toContain(credentialsChanged.msg);
        expect(page.emailForm.controls.currentPassword.value).toBe('');
        expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
      } finally { now.mockRestore(); }
    });
    it(kind + ' cancels HTTP and clears secrets when leaving, then releases the lock', async () => {
      const { harness, page } = await open(); me().flush({ ok: true, user });
      page.startSecurity(kind);
      if (kind === 'email') page.emailForm.setValue(emailDraft); else page.passwordForm.setValue(passwordDraft);
      page.saveCredentials(kind); const pending = http.expectOne(environment.apiUrl + '/auth/me/' + kind);
      await harness.navigateByUrl('/menu');
      expect(pending.cancelled).toBe(true);
      expect(page.emailForm.controls.currentPassword.value).toBe('');
      expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
      auth.getMe().subscribe(); me().flush({ ok: true, user });
    });
  }
  it('uncertain result offers a safe GET check and a 401 clears auth without false confirmation', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startSecurity('email'); page.emailForm.setValue(emailDraft); page.saveCredentials('email');
    http.expectOne(environment.apiUrl + '/auth/me/email').error(new ProgressEvent('error'));
    await harness.fixture.whenStable(); expect(page.uncertainResult()).toBe(true);
    page.checkAccount(); me().flush({}, { status: 401, statusText: 'Unauthorized' });
    await harness.fixture.whenStable();
    expect(auth.user()).toBeNull(); expect(harness.routeNativeElement!.textContent).not.toContain(credentialsChanged.msg);
  });

  it('Header logout while credentials are pending cancels HTTP and still ends at Home', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startSecurity('email'); page.emailForm.setValue(emailDraft); page.saveCredentials('email');
    const pending = http.expectOne(environment.apiUrl + '/auth/me/email');
    const header = TestBed.createComponent(Header); await header.whenStable();
    (header.nativeElement.querySelector('.logout') as HTMLButtonElement).click();
    await harness.fixture.whenStable(); await header.whenStable();
    expect(TestBed.inject(Router).url).toBe('/home'); expect(pending.cancelled).toBe(true);
    expect(page.emailForm.controls.currentPassword.value).toBe('');
    expect(auth.sessionEnd()!.reason).toBe('logout');
  });
  it('a late credential response cannot close or navigate a replacement session', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startSecurity('password'); page.passwordForm.setValue(passwordDraft); page.saveCredentials('password');
    const pending = http.expectOne(environment.apiUrl + '/auth/me/password');
    login({ token: 'replacement', user: { ...user, id: 'b' } });
    pending.flush(credentialsChanged); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/mi-cuenta');
    expect(auth.authenticationSnapshot()!.token).toBe('replacement');
    expect(auth.sessionEnd()).toBeNull();
    expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
  });

  it('expiration during a credential request cancels it without a false confirmation', async () => {
    const { harness, page } = await open(); me().flush({ ok: true, user });
    page.startSecurity('password'); page.passwordForm.setValue(passwordDraft); page.saveCredentials('password');
    const pending = http.expectOne(environment.apiUrl + '/auth/me/password');
    const now = vi.spyOn(Date, 'now').mockReturnValue(auth.authenticationSnapshot()!.expiresAt + 1);
    try {
      window.dispatchEvent(new Event('focus')); await harness.fixture.whenStable();
      expect(pending.cancelled).toBe(true);
      expect(auth.user()).toBeNull();
      expect(harness.routeNativeElement!.textContent).not.toContain(credentialsChanged.msg);
      expect(Object.values(page.passwordForm.getRawValue()).every(value => value === '')).toBe(true);
    } finally { now.mockRestore(); }
  });
});
