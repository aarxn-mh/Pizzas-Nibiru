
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
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../services/auth.service';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { routes } from '../../app.routes';
import { CartService } from '../../services/cart';
import { LoginPage } from './login-page';

describe('LoginPage', () => {
  let http: HttpTestingController;
  let component: LoginPage;
  let fixture: ComponentFixture<LoginPage>;
  const validData = { email: 'ana@example.com', password: 'demostracion' };

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [LoginPage], providers: [catalogForAccountTests, provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(LoginPage);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  afterEach(() => http.verify());

  function submit(): void {
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  function enter(name: string, value: string): HTMLInputElement {
    const input = fixture.nativeElement.querySelector('[formControlName="' + name + '"]') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('starts invalid, pristine and untouched without premature errors', () => {
    expect(component.form.invalid).toBe(true);
    expect(component.form.pristine).toBe(true);
    expect(component.form.untouched).toBe(true);
    expect(fixture.nativeElement.querySelector('.auth-error')).toBeNull();
    expect(fixture.nativeElement.querySelector('.auth-notice')).toBeNull();
    for (const control of Object.values(component.form.controls)) {
      expect(control.hasError('required')).toBe(true);
    }
  });

  it('marks every control touched, shows errors and focuses the first invalid field on submission', async () => {
    submit();
    await fixture.whenStable();
    for (const control of Object.values(component.form.controls)) expect(control.touched).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.auth-error').length).toBe(2);
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('input'));
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Revisa los campos');
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('#' + input.getAttribute('aria-describedby'))).toBeTruthy();
  });

  it('tracks dirty and touched separately and clears corrected email errors', async () => {
    const control = component.form.controls.email;
    const input = enter('email', 'incorrecto');
    await fixture.whenStable();
    expect(control.dirty).toBe(true);
    expect(control.touched).toBe(false);
    expect(control.hasError('email')).toBe(true);
    expect(fixture.nativeElement.querySelector('.auth-error').textContent).toContain('formato válido');
    input.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(control.touched).toBe(true);
    enter('email', 'ana@example.com');
    await fixture.whenStable();
    expect(control.valid).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(fixture.nativeElement.querySelector('.auth-error')).toBeNull();
  });

  it('focuses the first remaining invalid field rather than always the email', async () => {
    component.form.setValue(validData);
    component.form.controls.password.setValue('');
    submit();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[formControlName="password"]'));
    expect(component.form.invalid).toBe(true);
  });

  it('sends one real HTTP operation, prevents duplicate submissions and never stores or logs credentials', async () => {
    const cart = TestBed.inject(CartService);
    cart.addProduct('111111111111111111111111', 2);
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const log = vi.spyOn(console, 'log');
    try {
      component.form.setValue(validData);
      submit(); submit();
      await fixture.whenStable();
      expect(component.submitting()).toBe(true);
      expect((fixture.nativeElement.querySelector('.auth-submit') as HTMLButtonElement).disabled).toBe(true);
      const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', phone: '123', email: validData.email, role: 'CLIENT_ROLE' };
      const request = http.expectOne(environment.apiUrl + '/auth/login');
      expect(request.request.body).toEqual(validData);
      request.flush({ ok: true, token: 'demo-token', expiresIn: 1800, user });
      const profile = http.expectOne(environment.apiUrl + '/auth/me');
      expect(profile.request.headers.get('Authorization')).toBe('Bearer demo-token');
      profile.flush({ ok: true, user });
      await fixture.whenStable();
      expect(TestBed.inject(AuthService).user()).toEqual(user);
      expect(TestBed.inject(Router).url).toBe('/home');
      expect(cart.totalQuantity()).toBe(2);
      expect(storage).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled();
      expect(component.submitting()).toBe(false);
    } finally { storage.mockRestore(); log.mockRestore(); }
  });

  it('reports HTTP errors accessibly and permits correction without retrying automatically', async () => {
    for (const status of [400, 401, 409, 413, 429, 500, 503]) {
      component.form.setValue(validData); submit();
      const request = http.expectOne(environment.apiUrl + '/auth/login');
      request.flush({ ok: false, msg: 'internal-value-must-not-leak' }, { status, statusText: 'Error' });
      await fixture.whenStable();
      expect(component.submitting()).toBe(false);
      const feedback = fixture.nativeElement.querySelector('.auth-feedback') as HTMLElement;
      expect(feedback.getAttribute('role')).toBe('status');
      expect(feedback.textContent?.length).toBeGreaterThan(0);
      expect(feedback.textContent).not.toContain('internal-value-must-not-leak');
      http.expectNone(() => true);
      enter('email', 'other@example.com'); await fixture.whenStable();
      expect(component.feedback()).toBe('');
    }
  });

  it('cancels pending HTTP work when the component is destroyed', () => {
    component.form.setValue(validData); submit();
    const request = http.expectOne(environment.apiUrl + '/auth/login');
    fixture.destroy();
    expect(request.cancelled).toBe(true);
  });

  it('resets nonNullable controls to strings', () => {
    component.form.setValue(validData);
    component.form.reset();
    for (const control of Object.values(component.form.controls)) expect(control.value).toBe('');
  });

  it('does not navigate after /me 401 but preserves a valid session and informs about /me 503', async () => {
    const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role: 'CLIENT_ROLE' };
    component.form.setValue(validData); submit();
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'a', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' });
    await fixture.whenStable();
    expect(TestBed.inject(AuthService).isAuthenticated()).toBe(false);
    expect(TestBed.inject(Router).url).not.toBe('/home');
    component.form.setValue(validData); submit();
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'b', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({}, { status: 503, statusText: 'Unavailable' });
    await fixture.whenStable();
    expect(TestBed.inject(AuthService).isAuthenticated()).toBe(true);
    expect(TestBed.inject(AuthService).notice()).toContain('No se pudo actualizar');
    expect(TestBed.inject(Router).url).toBe('/home');
  });

  it('navigates to the other form using its actual routerLink', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/login');
    (harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).click();
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/register');
    expect(harness.routeNativeElement!.querySelector('h1')?.textContent).toBe('Crear una cuenta');
  });

  for (const [query, destination] of [
    ['?returnUrl=%2Fmi-cuenta', '/mi-cuenta'],
    ['?returnUrl=%2Fcarrito', '/carrito'],
    ['?returnUrl=%2Fcarrito&returnUrl=%2Fcarrito', '/home'],
    ['?returnUrl=%252Fcarrito', '/home'],
    ['?returnUrl=%2Fcarrito%3Fx%3D1', '/home'],
    ['?returnUrl=%2Fcarrito%23datos', '/home'],
    ['?returnUrl=%2Fcarrito%2F', '/home'],
    ['', '/home'],
    ['?returnUrl=https%3A%2F%2Fevil.example', '/home'],
    ['?returnUrl=%2F%2Fevil.example', '/home'],
    ['?returnUrl=%2Fdesconocida', '/home'],
    ['?returnUrl=%2Fmi-cuenta%3Fx%3D1', '/home'],
    ['?returnUrl=%2Fmi-cuenta%23datos', '/home'],
    ['?returnUrl=%2Fmi-cuenta&returnUrl=%2Fmi-cuenta', '/home'],
    ['?returnUrl=%252Fmi-cuenta', '/home'],
    ['?returnUrl=%2Fmi-cuenta%2F..%2Fhome', '/home'],
    ['?returnUrl=%2Fadmin%2Fcategorias%23datos', '/home'],
    ['?returnUrl=%2Fadmin%2Fcategorias%3Fx%3D1', '/home'],
    ['?returnUrl=%2Fadmin%2Fcategorias&returnUrl=%2Fadmin%2Fcategorias', '/home'],
    ['?returnUrl=%252Fadmin%252Fcategorias', '/home'],
  ]) {
    it('restricts post-login return for ' + (query || 'no query'), async () => {
      const harness = await RouterTestingHarness.create();
      const login = await harness.navigateByUrl('/login' + query, LoginPage);
      login.form.setValue(validData); login.onSubmit();
      const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role: 'CLIENT_ROLE' };
      http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'a', expiresIn: 1800, user });
      http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
      await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe(destination);
      if (destination === '/mi-cuenta') {
        http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
        await harness.fixture.whenStable();
        expect(harness.routeNativeElement!.querySelector('h1')!.textContent).toBe('Mi cuenta');
      }
    });
  }

  it('shows credential confirmation once and preserves safe return without sensitive state', async () => {
    const harness = await RouterTestingHarness.create();
    await TestBed.inject(Router).navigateByUrl('/login?returnUrl=%2Fmi-cuenta', { state: { credentialsChanged: true } });
    await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.querySelector('.auth-feedback')!.textContent).toBe('Credenciales actualizadas correctamente. Inicia sesión nuevamente.');
    expect(history.state?.credentialsChanged).toBeUndefined();
    const reentry = TestBed.createComponent(LoginPage); await reentry.whenStable();
    expect(reentry.componentInstance.feedback()).toBe('');
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
  });

  for (const role of ['ADMIN_ROLE', 'CLIENT_ROLE']) it('returns to the administrative route only when /me confirms ' + role, async () => {
    const harness = await RouterTestingHarness.create();
    const login = await harness.navigateByUrl('/login?returnUrl=%2Fadmin%2Fcategorias', LoginPage);
    login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await new Promise(resolve => setTimeout(resolve, 0));
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable();
    if (role === 'ADMIN_ROLE') {
      http.expectOne(environment.apiUrl + '/admin/categories').flush({ ok: true, categories: [] }); await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe('/admin/categorias');
    } else expect(TestBed.inject(Router).url).toBe('/home');
  });
  it('preserves the separate registration confirmation', async () => {
    const harness = await RouterTestingHarness.create();
    await TestBed.inject(Router).navigateByUrl('/login', { state: { registrationSuccess: true } });
    await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.querySelector('.auth-feedback')!.textContent).toBe('Cuenta creada correctamente. Ya puedes iniciar sesión.');
    history.replaceState({}, '');
  });

  it('consumes credential history state once while preserving unrelated Router state', async () => {
    history.replaceState({ credentialsChanged: true, navigationId: 7 }, '');
    try {
      const first = TestBed.createComponent(LoginPage); await first.whenStable();
      expect(first.componentInstance.feedback()).toBe('Credenciales actualizadas correctamente. Inicia sesión nuevamente.');
      expect(history.state.credentialsChanged).toBeUndefined();
      expect(history.state.navigationId).toBe(7);
      const second = TestBed.createComponent(LoginPage); await second.whenStable();
      expect(second.componentInstance.feedback()).toBe('');
    } finally { history.replaceState({}, ''); }
  });
  for (const role of ['ADMIN_ROLE', 'CLIENT_ROLE']) it('returns to products only when live guard confirms ' + role, async () => {
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?returnUrl=%2Fadmin%2Fproductos', LoginPage);
    login.form.setValue(validData); login.onSubmit(); const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user }); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user }); await harness.fixture.whenStable();
    if (role === 'ADMIN_ROLE') {
      http.expectOne(environment.apiUrl + '/admin/products').flush({ ok: true, products: [] }); http.expectOne(environment.apiUrl + '/admin/categories').flush({ ok: true, categories: [] }); await harness.fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe('/admin/productos');
    } else expect(TestBed.inject(Router).url).toBe('/home');
  });
  for (const query of ['returnUrl=%2Fadmin%2Fproductos&returnUrl=%2Fadmin%2Fproductos', 'returnUrl=https%3A%2F%2Fevil.example', 'returnUrl=%2Fadmin%2Fproductos%2F', 'returnUrl=%2Fadmin%2Fproductos%3Fx%3D1']) it('rejects unsafe products return ' + query, async () => {
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?' + query, LoginPage); login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role: 'ADMIN_ROLE' };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user }); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/home');
  });

  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) it('preserves a guest cart only for client return, never performs a purchase: ' + role, async () => {
    const cart = TestBed.inject(CartService); cart.addProduct('1'.repeat(24), 2);
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?returnUrl=%2Fcarrito', LoginPage);
    login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'a', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user }); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe(role === 'CLIENT_ROLE' ? '/carrito' : '/home');
    expect(cart.totalQuantity()).toBe(role === 'CLIENT_ROLE' ? 2 : 0); http.expectNone(req => req.url.includes('orders') || req.url.includes('checkout'));
  });

  for (const role of ['ADMIN_ROLE', 'CLIENT_ROLE']) it('returns to users only after the live guard confirms ' + role, async () => {
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?returnUrl=%2Fadmin%2Fusuarios', LoginPage);
    login.form.setValue(validData); login.onSubmit(); const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user }); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await new Promise(resolve => setTimeout(resolve, 0)); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user }); await harness.fixture.whenStable();
    if (role === 'ADMIN_ROLE') {
      http.expectOne(environment.apiUrl + '/admin/users').flush({ ok: true, users: [] }); await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/admin/usuarios');
    } else expect(TestBed.inject(Router).url).toBe('/home');
  });
  for (const query of ['returnUrl=%2Fadmin%2Fusuarios&returnUrl=%2Fadmin%2Fusuarios', 'returnUrl=%252Fadmin%252Fusuarios', 'returnUrl=%2Fadmin%2Fusuarios%3Fx%3D1', 'returnUrl=%2Fadmin%2Fusuarios%23datos', 'returnUrl=%2Fadmin%2Fusuarios%2F']) it('rejects manipulated users return ' + query, async () => {
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?' + query, LoginPage); login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role: 'ADMIN_ROLE' };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user }); http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/home'); http.expectNone(environment.apiUrl + '/admin/users');
  });

  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) it('checks live permissions on the exact coupon return for ' + role, async () => {
    const harness = await RouterTestingHarness.create();
    const login = await harness.navigateByUrl('/login?returnUrl=%2Fadmin%2Fcupones', LoginPage);
    login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await new Promise(resolve => setTimeout(resolve, 0));
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable();
    if (role === 'ADMIN_ROLE') {
      http.expectOne(environment.apiUrl + '/admin/coupons').flush({ ok: true, coupons: [], evaluatedAt: '2027-01-01T00:00:00.000Z' });
      await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/admin/cupones');
    } else expect(TestBed.inject(Router).url).toBe('/home');
  });
  for (const query of ['returnUrl=%2Fadmin%2Fcupones&returnUrl=%2Fadmin%2Fcupones',
    'returnUrl=%252Fadmin%252Fcupones', 'returnUrl=%2Fadmin%2Fcupones%3Fx%3D1',
    'returnUrl=%2Fadmin%2Fcupones%23datos', 'returnUrl=%2Fadmin%2Fcupones%2F']) it('rejects manipulated coupon return ' + query, async () => {
    const harness = await RouterTestingHarness.create();
    const login = await harness.navigateByUrl('/login?' + query, LoginPage); login.form.setValue(validData); login.onSubmit();
    const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: validData.email, phone: '123', role: 'ADMIN_ROLE' };
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user });
    http.expectOne(environment.apiUrl + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/home');
    http.expectNone(environment.apiUrl + '/admin/coupons');
  });
});

describe('Checkout: retorno seguro mediante Login y Registro', () => {
  let http: HttpTestingController;
  const api = environment.apiUrl;
  const data = { email: 'ana@example.com', password: 'demostracion' };
  const user = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Demo', email: data.email, phone: '123', role: 'CLIENT_ROLE' };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [catalogForAccountTests, provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); history.replaceState({}, ''); });
  for (const role of ['CLIENT_ROLE','ADMIN_ROLE']) it('retorno Mis pedidos para ' + role, async () => {
    const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?returnUrl=%2Fmis-pedidos', LoginPage);
    const cart = TestBed.inject(CartService); cart.addProduct('1'.repeat(24), 2); login.form.setValue(data); login.onSubmit();
    http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user: { ...user, role } });
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role } }); await new Promise(resolve => setTimeout(resolve, 0));
    if (role === 'CLIENT_ROLE') http.expectOne(api + '/auth/me').flush({ ok: true, user }); await harness.fixture.whenStable();
    if (role === 'CLIENT_ROLE') {
      http.expectOne(api + '/orders?page=1').flush({ ok: true, orders: [], pagination: { page: 1, pageSize: 20, hasNext: false } });
      await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/mis-pedidos'); expect(cart.totalQuantity()).toBe(2);
    } else { expect(TestBed.inject(Router).url).toBe('/home'); http.expectNone(api + '/orders?page=1'); }
  });
  for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) it('Login con retorno Checkout y rol ' + role, async () => {
    const harness = await RouterTestingHarness.create();
    const login = await harness.navigateByUrl('/login?returnUrl=%2Fcheckout', LoginPage);
    const cart = TestBed.inject(CartService); cart.addProduct('1'.repeat(24), 2);
    login.form.setValue(data); login.onSubmit();
    http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800, user: { ...user, role } });
    http.expectOne(api + '/auth/me').flush({ ok: true, user: { ...user, role } });
    await new Promise(resolve => setTimeout(resolve, 0));
    if (role === 'CLIENT_ROLE') http.expectOne(api + '/auth/me').flush({ ok: true, user });
    await harness.fixture.whenStable();
    if (role === 'CLIENT_ROLE') {
      const request = http.expectOne(api + '/checkout/quote'); expect(request.request.body.items).toEqual([{ productId: '1'.repeat(24), quantity: 2 }]);
      request.flush({ ok: true, evaluatedAt: '2027-01-15T00:00:00.000Z', quote: { currency: 'MXN', items: [{ productId: '1'.repeat(24), quantity: 2,
        name: 'Pizza de prueba', image: '/images/home/category-pizza.png', unitPrice: 189, lineSubtotal: 378 }], subtotal: 378, discount: 0, total: 378, coupon: { status: 'NONE' } } });
      await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/checkout'); expect(cart.totalQuantity()).toBe(2);
    } else { expect(TestBed.inject(Router).url).toBe('/home'); expect(cart.items()).toEqual([]); http.expectNone(api + '/checkout/quote'); }
  });
  it('conserva Checkout al registrarse y al volver al Login, sin iniciar sesión automáticamente', async () => {
    const harness = await RouterTestingHarness.create(); await harness.navigateByUrl('/login?returnUrl=%2Fcheckout', LoginPage);
    (harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).click(); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/register?returnUrl=%2Fcheckout');
    const register = harness.routeDebugElement!.componentInstance as any;
    expect((harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).getAttribute('href')).toBe('/login?returnUrl=%2Fcheckout');
    register.form.setValue({ firstName: 'Ana', lastName: 'Demo', phone: '123', ...data, confirmPassword: data.password }); register.onSubmit();
    http.expectOne(api + '/auth/register').flush({ ok: true, msg: 'Cliente registrado correctamente' }); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fcheckout');
    expect(harness.routeNativeElement!.textContent).toContain('Cuenta creada correctamente'); expect(TestBed.inject(AuthService).isAuthenticated()).toBe(false);
    http.expectNone(api + '/auth/login');
  });
  it('conserva Mis pedidos al registrarse y al volver al Login, sin iniciar sesión automáticamente', async () => {
    const harness = await RouterTestingHarness.create(); await harness.navigateByUrl('/login?returnUrl=%2Fmis-pedidos', LoginPage);
    (harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).click(); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/register?returnUrl=%2Fmis-pedidos');
    const register = harness.routeDebugElement!.componentInstance as any;
    expect((harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).getAttribute('href')).toBe('/login?returnUrl=%2Fmis-pedidos');
    register.form.setValue({ firstName: 'Ana', lastName: 'Demo', phone: '123', ...data, confirmPassword: data.password }); register.onSubmit();
    http.expectOne(api + '/auth/register').flush({ ok: true, msg: 'Cliente registrado correctamente' }); await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmis-pedidos');
    expect(harness.routeNativeElement!.textContent).toContain('Cuenta creada correctamente'); expect(TestBed.inject(AuthService).isAuthenticated()).toBe(false);
    http.expectNone(api + '/auth/login');
  });
  for (const target of ['/mi-cuenta', '/carrito', '/admin/categorias', '/admin/productos', '/admin/usuarios', '/admin/cupones', '/checkout', '/mis-pedidos']) {
    it('conserva destino seguro ' + target, async () => {
      const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?returnUrl=' + encodeURIComponent(target), LoginPage);
      expect(login.returnUrl).toBe(target);
      (harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).click(); await harness.fixture.whenStable();
      expect((harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).getAttribute('href')).toBe('/login?returnUrl=' + encodeURIComponent(target));
    });
  }
  for (const query of ['returnUrl=%2Fcheckout&returnUrl=%2Fcheckout', 'returnUrl=%252Fcheckout', 'returnUrl=%2Fcheckout%2F', 'returnUrl=%2Fcheckout%3Fx%3D1',
    'returnUrl=%2Fcheckout%23x', 'returnUrl=https%3A%2F%2Fevil.example', 'returnUrl=%2F%2Fevil.example']) {
    it('rechaza retorno manipulado ' + query, async () => {
      const harness = await RouterTestingHarness.create(); const login = await harness.navigateByUrl('/login?' + query, LoginPage);
      expect(login.returnUrl).toBeNull();
      expect((harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).getAttribute('href')).toBe('/register');
      await harness.navigateByUrl('/register?' + query);
      expect((harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).getAttribute('href')).toBe('/login');
    });
  }
});
