import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ProductCard } from '../../components/product-card/product-card';
import { ProductService } from '../../services/product';
import { catchError, EMPTY } from 'rxjs';
import { Product } from '../../interfaces/product.interface';

@Component({
  selector: 'app-menu-page',
  standalone: true,
  imports: [ProductCard, RouterLink],
  templateUrl: './menu-page.html',
  styleUrl: './menu-page.css',
})
export class MenuPage {
  readonly catalog = inject(ProductService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly categories = this.catalog.categories;
  private readonly categoryParameterCount = signal(0);
  readonly searchText = signal('');
  readonly selectedCategory = signal<string | null>(null);

  readonly filterProblem = computed(() => {
    const id = this.selectedCategory();
    if (this.categoryParameterCount() > 1) return 'El filtro de categoría está repetido. Selecciona todo el menú para continuar.';
    if (id === null) return '';
    if (['pizza', 'pasta', 'burgers', 'salads', 'breakfast', 'soups'].includes(id)) return 'Este enlace corresponde al catálogo anterior. Consulta todo el menú para elegir una categoría actual.';
    if (!/^[a-f\d]{24}$/i.test(id)) return 'El filtro de categoría no es válido. Selecciona todo el menú para continuar.';
    if (this.catalog.verified() && !this.catalog.getCategoryById(id)) return 'La categoría no está disponible en el catálogo público.';
    return '';
  });

  readonly currentCategory = computed(() =>
    this.categories().find(category => category.id === this.selectedCategory()) ?? null
  );

  readonly filteredProducts = computed<readonly Product[]>(() => {
    if (this.filterProblem()) return [];
    const categoryId = this.selectedCategory();
    const query = this.normalize(this.searchText().trim());
    return this.catalog.products().filter(product =>
      product.active &&
      this.categories().some(category => category.id === product.categoryId) &&
      (categoryId === null || product.categoryId === categoryId) &&
      this.normalize(product.name).includes(query)
    );
  });

  constructor() {
    // También responde a cambios de parámetro sin destruir esta página.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(params => {
      const values = params.getAll('categoria');
      this.categoryParameterCount.set(values.length);
      this.selectedCategory.set(values.length ? values[0]!.toLowerCase() : null);
    });
    this.refresh();
  }

  refresh(): void { this.catalog.refresh().pipe(catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe(); }

  selectCategory(categoryId: string | null): void {
    // La URL es la fuente de la selección; la suscripción actualiza el signal.
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { categoria: categoryId },
      queryParamsHandling: 'merge',
      preserveFragment: true,
    });
  }

  resetFilters(): void {
    this.searchText.set('');
    this.selectCategory(null);
  }

  private normalize(value: string): string {
    return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-MX');
  }
}
