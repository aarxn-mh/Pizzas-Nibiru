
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
import { RegisterPage } from './register-page';

describe('RegisterPage', () => {
  let http: HttpTestingController;
  let component: RegisterPage;
  let fixture: ComponentFixture<RegisterPage>;
  const validData = { firstName: 'Ana', lastName: 'Pérez', email: 'ana@example.com', phone: '+52 444 123 4567', password: 'demostracion', confirmPassword: 'demostracion' };

  beforeEach(async () => {
    TestBed.configureTestingModule({ imports: [RegisterPage], providers: [catalogForAccountTests, provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(RegisterPage);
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
    expect(fixture.nativeElement.querySelectorAll('.auth-error').length).toBe(6);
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
    expect(cart.addProduct('111111111111111111111111', 2)).toBe(true);
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const log = vi.spyOn(console, 'log');
    try {
      component.form.setValue(validData);
      submit(); submit();
      await fixture.whenStable();
      expect(component.submitting()).toBe(true);
      expect((fixture.nativeElement.querySelector('.auth-submit') as HTMLButtonElement).disabled).toBe(true);
      const request = http.expectOne(environment.apiUrl + '/auth/register');
      expect(request.request.body).toEqual(validData);
      request.flush({ ok: true, msg: 'Cliente registrado correctamente' }, { status: 201, statusText: 'Created' });
      await fixture.whenStable();
      expect(TestBed.inject(Router).url).toBe('/login');
      expect(TestBed.inject(AuthService).user()).toBeNull();
      expect(cart.totalQuantity()).toBe(2);
      expect(component.form.controls.password.value).toBe('');
      expect(storage).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled();
      expect(component.submitting()).toBe(false);
    } finally { storage.mockRestore(); log.mockRestore(); }
  });

  it('reports HTTP errors accessibly and permits correction without retrying automatically', async () => {
    for (const status of [400, 401, 409, 413, 429, 500, 503]) {
      component.form.setValue(validData); submit();
      const request = http.expectOne(environment.apiUrl + '/auth/register');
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
    const request = http.expectOne(environment.apiUrl + '/auth/register');
    fixture.destroy();
    expect(request.cancelled).toBe(true);
  });

  it('resets nonNullable controls to strings', () => {
    component.form.setValue(validData);
    component.form.reset();
    for (const control of Object.values(component.form.controls)) expect(control.value).toBe('');
  });

  it('validates mismatches at group level and focuses the confirmation', async () => {
    component.form.setValue({ ...validData, confirmPassword: 'diferente' });
    expect(component.form.hasError('passwordMismatch')).toBe(true);
    expect(component.form.controls.confirmPassword.valid).toBe(true);
    submit();
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('[formControlName="confirmPassword"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('.auth-error').textContent).toBe('Las contraseñas no coinciden.');
    enter('confirmPassword', validData.password);
    await fixture.whenStable();
    expect(component.form.valid).toBe(true);
    expect(component.form.hasError('passwordMismatch')).toBe(false);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(fixture.nativeElement.querySelector('.auth-error')).toBeNull();
    enter('password', 'cambiada');
    await fixture.whenStable();
    expect(component.form.hasError('passwordMismatch')).toBe(true);
  });

  it('keeps required errors distinct, applies password policy and preserves unrestricted names and phone', () => {
    component.form.setValue({ ...validData, confirmPassword: '' });
    expect(component.form.controls.confirmPassword.hasError('required')).toBe(true);
    expect(component.form.hasError('passwordMismatch')).toBe(false);
    component.form.setValue({ ...validData, firstName: '李', lastName: "O’Connor", phone: '123', password: 'abcdefgh', confirmPassword: 'abcdefgh' });
    expect(component.form.valid).toBe(true);
  });

  it('navigates to the other form using its actual routerLink', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/register');
    (harness.routeNativeElement!.querySelector('.auth-switch a') as HTMLAnchorElement).click();
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/login');
    expect(harness.routeNativeElement!.querySelector('h1')?.textContent).toBe('Iniciar sesión');
  });
});
