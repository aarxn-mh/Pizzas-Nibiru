
import { computed, signal } from '@angular/core';
import { of } from 'rxjs';
import { ProductService } from './services/product';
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
  beforeEach(() => TestBed.configureTestingModule({ imports: [App], providers: [catalogForAccountTests, provideRouter(routes)] }));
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
    await harness.navigateByUrl('/producto/' + '1'.repeat(24), ProductDetailPage);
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
