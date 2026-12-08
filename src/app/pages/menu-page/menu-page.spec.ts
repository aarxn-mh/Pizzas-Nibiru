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
import { MenuPage } from './menu-page';
describe('MenuPage HTTP', () => {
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

  it('renders API products and detail links without featured badges', async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/menu', MenuPage); finish(); await harness.fixture.whenStable();
    expect(page.filteredProducts().length).toBe(3); expect(harness.routeNativeElement!.querySelector('app-product-card a')!.getAttribute('href')).toBe('/producto/' + product.id); expect(harness.routeNativeElement!.querySelector('.badge')).toBeNull(); expect(harness.routeNativeElement!.textContent).toContain('No disponible');
  });
  it('keeps the category URL during loading and combines local search without additional HTTP', async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/menu?categoria=' + category.id, MenuPage); expect(page.filterProblem()).toBe(''); expect(harness.routeNativeElement!.textContent).not.toContain('0 productos encontrados'); finish(); await harness.fixture.whenStable(); expect(page.filteredProducts().length).toBe(2);
    const input = harness.routeNativeElement!.querySelector('input') as HTMLInputElement; input.value = '  CLASICA '; input.dispatchEvent(new Event('input', { bubbles: true })); await harness.fixture.whenStable(); expect(page.filteredProducts().map(item => item.id)).toEqual([product.id]);
    expect(await harness.navigateByUrl('/menu?categoria=' + otherCategory.id, MenuPage)).toBe(page); expect(page.filteredProducts()).toEqual([]); page.resetFilters(); await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/menu'); expect(page.filteredProducts().length).toBe(3); http.expectNone(() => true);
  });
  for (const [query, message] of [['categoria=pizza', 'catálogo anterior'], ['categoria=bad', 'no es válido'], ['categoria=' + 'a'.repeat(24), 'no está disponible'], ['categoria=' + category.id + '&categoria=' + category.id, 'repetido']]) it('explains category URL ' + query, async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/menu?' + query, MenuPage); finish(); await harness.fixture.whenStable(); expect(page.filterProblem()).toContain(message); expect(page.filteredProducts()).toEqual([]); expect(harness.routeNativeElement!.querySelector('.filter-summary')).toBeNull(); expect(harness.routeNativeElement!.textContent).toContain('Corrige el filtro'); expect(harness.routeNativeElement!.textContent).toContain('Ver todo el menú'); expect(TestBed.inject(Router).url).toContain(query!);
  });
  it('does not report a missing category after HTTP failure and distinguishes a visible empty category', async () => {
    const harness = await RouterTestingHarness.create(); const page = await harness.navigateByUrl('/menu?categoria=' + otherCategory.id, MenuPage); http.expectOne(api + '/categories').error(new ProgressEvent('error')); expect(http.expectOne(api + '/products').cancelled).toBe(true); await harness.fixture.whenStable(); expect(page.filterProblem()).toBe('');
    page.refresh(); finish([product]); await harness.fixture.whenStable(); expect(page.currentCategory()?.name).toBe(otherCategory.name); expect(page.filteredProducts()).toEqual([]);
  });
  it('navigates from Home category cards and preserves unrelated query parameters', async () => {
    const harness = await RouterTestingHarness.create('/home'); finish(); await harness.fixture.whenStable(); (harness.routeNativeElement!.querySelector('app-category-card a') as HTMLAnchorElement).click(); await new Promise(resolve => setTimeout(resolve, 0)); finish(); await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toBe('/menu?categoria=' + category.id);
    const page = await harness.navigateByUrl('/menu?origen=home', MenuPage); page.selectCategory(otherCategory.id); await harness.fixture.whenStable(); expect(TestBed.inject(Router).url).toContain('origen=home'); expect(page.selectedCategory()).toBe(otherCategory.id);
  });
});
