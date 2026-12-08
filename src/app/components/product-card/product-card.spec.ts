import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ProductCard } from './product-card';


describe('ProductCard', () => {
  it('renders supplied data and a catalog route', async () => {
    TestBed.configureTestingModule({ imports: [ProductCard], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(ProductCard);
    const service = { categories: [{ id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true }],
      products: [ { id: '1'.repeat(24), name: 'Pizza', description: 'Prueba', price: 189, image: '/images/home/category-pizza.png', categoryId: '2'.repeat(24), active: true, available: true, featured: true }, {},
        { id: '3'.repeat(24), name: 'Hamburguesa', description: 'Prueba', price: 119, image: '/images/home/category-burgers.png', categoryId: '2'.repeat(24), active: true, available: false, featured: false }] };
    fixture.componentRef.setInput('product', service.products[0]);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h3')?.textContent).toBe(service.products[0].name);
    expect(element.querySelector('a')?.getAttribute('href')).toContain('/producto/');
  });

  it('renders the menu variant without featured branding and preserves availability', async () => {
    TestBed.configureTestingModule({ imports: [ProductCard], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(ProductCard);
    const service = { categories: [{ id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true }],
      products: [ { id: '1'.repeat(24), name: 'Pizza', description: 'Prueba', price: 189, image: '/images/home/category-pizza.png', categoryId: '2'.repeat(24), active: true, available: true, featured: true }, {},
        { id: '3'.repeat(24), name: 'Hamburguesa', description: 'Prueba', price: 119, image: '/images/home/category-burgers.png', categoryId: '2'.repeat(24), active: true, available: false, featured: false }] };
    fixture.componentRef.setInput('product', service.products[2]);
    fixture.componentRef.setInput('variant', 'menu');
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.menu-card')).toBeTruthy();
    expect(element.querySelector('.badge')).toBeNull();
    expect(element.textContent).toContain('No disponible');
    expect(element.querySelector('a')?.getAttribute('href')).toBe('/producto/' + '3'.repeat(24));
  });
});
