import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { ProductService } from '../../services/product';
import { CartService } from '../../services/cart';
import { AuthService } from '../../services/auth.service';
import { authInterceptor } from '../../interceptors/auth.interceptor';
import { environment } from '../../../environments/environment';
const api = environment.apiUrl;
const category = { id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true };
const otherCategory = { ...category, id: '4'.repeat(24), name: 'Pastas' };
const product = { id: '1'.repeat(24), name: 'Pizza clásica', description: 'Prueba', price: 189, image: category.image, categoryId: category.id, active: true, available: true, featured: true };
const other = { ...product, id: '3'.repeat(24), name: 'Pasta', categoryId: otherCategory.id, price: 129, available: false };
const notFeatured = { ...product, id: '5'.repeat(24), name: 'Pizza sencilla', featured: false };
import { HomePage } from './home-page';
describe('HomePage HTTP', () => {
  let http: HttpTestingController;
  beforeEach(() => { TestBed.configureTestingModule({ providers: [provideRouter(routes), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] }); http = TestBed.inject(HttpTestingController); });
  afterEach(() => http.verify());
  function finish(products = [product, other, notFeatured], categories = [category, otherCategory]) {
    http.expectOne(api + '/categories').flush({ ok: true, categories }); http.expectOne(api + '/products').flush({ ok: true, products });
  }
  function login(role = 'CLIENT_ROLE') {
    TestBed.inject(AuthService).login({ email: 'a@example.com', password: 'demo' }).subscribe(); http.expectOne(api + '/auth/login').flush({ ok: true, token: 'demo', expiresIn: 1800,
      user: { id: 'client', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role } });
  }

  it('renders API categories and actual featured products including unavailable ones', async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/home', HomePage); expect(page.catalog.loading()).toBe(true); finish(); await harness.fixture.whenStable();
    expect(harness.routeNativeElement!.querySelectorAll('app-category-card').length).toBe(2); expect(harness.routeNativeElement!.querySelectorAll('app-product-card').length).toBe(2); expect(harness.routeNativeElement!.textContent).toContain('No disponible'); expect(harness.routeNativeElement!.textContent).not.toContain('demostración');
  });
  it('keeps previous data after error and distinguishes confirmed empty data', async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/home', HomePage); await harness.fixture.whenStable(); expect(harness.routeNativeElement!.querySelector('.empty-message')).toBeNull(); finish(); await harness.fixture.whenStable();
    page.refresh(); http.expectOne(api + '/categories').flush({ ok: true, categories: [] }); http.expectOne(api + '/products').error(new ProgressEvent('error')); await harness.fixture.whenStable(); expect(page.categories().length).toBe(2); expect(harness.routeNativeElement!.querySelector('[role=alert]')).toBeTruthy();
    page.refresh(); finish([], []); await harness.fixture.whenStable(); expect(harness.routeNativeElement!.textContent).toContain('Por ahora no hay productos destacados.'); expect(harness.routeNativeElement!.textContent).toContain('Por ahora no hay categorías disponibles.');
  });
});
