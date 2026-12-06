import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { App } from './app';
import { routes } from './app.routes';
import { HomePage } from './pages/home-page/home-page';
import { MenuPage } from './pages/menu-page/menu-page';
import { ProductDetailPage } from './pages/product-detail-page/product-detail-page';
import { CartPage } from './pages/cart-page/cart-page';
import { LoginPage } from './pages/login-page/login-page';
import { RegisterPage } from './pages/register-page/register-page';
import { NotFoundPage } from './pages/not-found-page/not-found-page';

describe('App', () => {
  beforeEach(() => TestBed.configureTestingModule({ imports: [App], providers: [provideRouter(routes)] }));
  it('renders the shared layout with a skip target', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('header')).toBeTruthy();
    expect(element.querySelector('main#main-content')).toBeTruthy();
    expect(element.querySelector('footer')).toBeTruthy();
  });
  it('renders the actual public components, including RegisterPage rather than NotFoundPage', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/', HomePage);
    await harness.navigateByUrl('/menu', MenuPage);
    await harness.navigateByUrl('/producto/pizza-pepperoni', ProductDetailPage);
    await harness.navigateByUrl('/carrito', CartPage);
    await harness.navigateByUrl('/login', LoginPage);
    await harness.navigateByUrl('/register', RegisterPage);
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Crear una cuenta');
    await harness.navigateByUrl('/registro', NotFoundPage);
    await harness.navigateByUrl('/no-existe', NotFoundPage);
  });
  it('protects only the new account route for visitors', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/mi-cuenta', LoginPage);
    expect(TestBed.inject(Router).url).toBe('/login?returnUrl=%2Fmi-cuenta');
  });
});
