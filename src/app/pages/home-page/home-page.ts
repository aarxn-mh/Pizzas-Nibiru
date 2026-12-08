import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY } from 'rxjs';
import { inject, DestroyRef } from '@angular/core';
import { RouterLink } from '@angular/router';
import { HeroBanner } from '../../components/hero-banner/hero-banner';
import { CategoryCard } from '../../components/category-card/category-card';
import { ProductCard } from '../../components/product-card/product-card';
import { ProductService } from '../../services/product';
import { Component } from '@angular/core';

@Component({
  selector: 'app-home-page',
  standalone: true,
  imports: [HeroBanner, CategoryCard, ProductCard, RouterLink],
  templateUrl: './home-page.html',
  styleUrl: './home-page.css',
})
export class HomePage {
  readonly catalog = inject(ProductService);
  private readonly destroyRef = inject(DestroyRef);
  readonly categories = this.catalog.categories;
  readonly featuredProducts = this.catalog.featuredProducts;

  constructor() { this.refresh(); }
  refresh(): void { this.catalog.refresh().pipe(catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe(); }
}
