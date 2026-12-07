import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Header } from './header';
import { CartService } from '../../services/cart';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { AuthService } from '../../services/auth.service';
import { environment } from '../../../environments/environment';

describe('Header', () => {
  it('shows the Administration route only for a current administrator without duplicating roles', async () => {
    TestBed.configureTestingModule({ imports: [Header], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(Header), auth = TestBed.inject(AuthService), http = TestBed.inject(HttpTestingController);
    await fixture.whenStable(); expect(fixture.nativeElement.querySelector('.admin-link')).toBeNull();
    for (const role of ['CLIENT_ROLE', 'ADMIN_ROLE']) {
      auth.login({ email: 'a@example.com', password: 'demo' }).subscribe();
      http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800,
        user: { id: 'a', firstName: 'Nombre largo '.repeat(15), lastName: 'Demo', email: 'a@example.com', phone: '123', role } });
      await fixture.whenStable(); const link = fixture.nativeElement.querySelector('.admin-link');
      if (role === 'ADMIN_ROLE') expect(link.getAttribute('href')).toBe('/admin/categorias'); else expect(link).toBeNull();
      expect(fixture.nativeElement.querySelector('.account-name').getAttribute('href')).toBe('/mi-cuenta');
      expect(fixture.nativeElement.querySelector('.basket')).toBeTruthy();
    }
    auth.logout(); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('.admin-link')).toBeNull(); http.verify();
  });
  it('shows a long authenticated name and logs out locally without losing public navigation', async () => {
    TestBed.configureTestingModule({ imports: [Header], providers: [provideRouter([{ path: 'home', component: Header }]), provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(Header);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('a.login')).toBeTruthy();
    const auth = TestBed.inject(AuthService), http = TestBed.inject(HttpTestingController);
    const name = 'Nombre muy largo '.repeat(10);
    auth.login({ email: 'a@example.com', password: 'demo' }).subscribe();
    http.expectOne(environment.apiUrl + '/auth/login').flush({ ok: true, token: 'a', expiresIn: 1800,
      user: { id: 'a', firstName: name, lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' } });
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.account-name').textContent).toBe(name);
    expect(fixture.nativeElement.querySelector('.account-name').getAttribute('href')).toBe('/mi-cuenta');
    expect(fixture.nativeElement.querySelector('.account-name').getAttribute('aria-label')).toBe('Mi cuenta de ' + name);
    expect(fixture.nativeElement.querySelector('a.login')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('nav a').length).toBe(4);
    (fixture.nativeElement.querySelector('.logout') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(auth.user()).toBeNull();
    expect(fixture.nativeElement.querySelector('a.login')).toBeTruthy();
    http.verify();
  });
  it('reacts to additions, increments, decrements, removals and clearing', async () => {
    TestBed.configureTestingModule({ imports: [Header], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(Header);
    const cart = TestBed.inject(CartService);
    const check = async (quantity: number) => {
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('.basket-count').textContent).toBe(String(quantity));
      expect(fixture.nativeElement.querySelector('.basket').getAttribute('aria-label')).toBe(`Carrito, ${quantity} unidades`);
    };
    await check(0);
    cart.addProduct('pizza-pepperoni', 2);
    await check(2);
    cart.increaseQuantity('pizza-pepperoni');
    await check(3);
    cart.decreaseQuantity('pizza-pepperoni');
    await check(2);
    cart.addProduct('pasta-casa');
    cart.removeProduct('pizza-pepperoni');
    await check(1);
    cart.clear();
    await check(0);
  });
  it('renders links to existing routes', async () => {
    TestBed.configureTestingModule({ imports: [Header], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(Header);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('a[href]').length).toBeGreaterThan(0);
  });

  it('toggles navigation and returns focus to its button on Escape', async () => {
    TestBed.configureTestingModule({ imports: [Header], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(Header);
    await fixture.whenStable();
    const button = fixture.nativeElement.querySelector('.menu-toggle') as HTMLButtonElement;
    const nav = fixture.nativeElement.querySelector('#main-navigation') as HTMLElement;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    await fixture.whenStable();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(nav.classList.contains('is-open')).toBe(true);
    nav.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });
});
