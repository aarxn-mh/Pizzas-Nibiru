import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CategoryCard } from './category-card';


describe('CategoryCard', () => {
  it('renders supplied data and a catalog route', async () => {
    TestBed.configureTestingModule({ imports: [CategoryCard], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(CategoryCard);
    const service = { categories: [{ id: '2'.repeat(24), name: 'Pizzas', description: 'Prueba', image: '/images/home/category-pizza.png', active: true }],
      products: [ { id: '1'.repeat(24), name: 'Pizza', description: 'Prueba', price: 189, image: '/images/home/category-pizza.png', categoryId: '2'.repeat(24), active: true, available: true, featured: true }, {},
        { id: '3'.repeat(24), name: 'Hamburguesa', description: 'Prueba', price: 119, image: '/images/home/category-burgers.png', categoryId: '2'.repeat(24), active: true, available: false, featured: false }] };
    fixture.componentRef.setInput('category', service.categories[0]);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h3')?.textContent).toBe(service.categories[0].name);
    expect(element.querySelector('a')?.getAttribute('href')).toContain('/menu?categoria=');
  });
});
