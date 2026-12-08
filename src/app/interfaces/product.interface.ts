import type { Category } from './category.interface';

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: number;
  readonly image: string;
  readonly categoryId: string;
  readonly available: boolean;
  readonly active: boolean;
  readonly featured: boolean;
}

export interface CreateProductRequest {
  name: string;
  description: string;
  price: number;
  image: string;
  categoryId: string;
  available?: boolean;
  active?: boolean;
  featured?: boolean;
}
export type UpdateProductRequest = Partial<CreateProductRequest>;
export interface ProductFilters { category?: string; active?: boolean; available?: boolean; }
export interface ProductsResponse { ok: true; products: readonly Product[]; }
export interface ProductResponse { ok: true; product: Product; }
export interface ProductMutationResponse extends ProductResponse { msg: string; }

export const PRODUCT_IMAGE_OPTIONS = [
  { value: '/images/home/category-pizza.png', label: 'Pizza' },
  { value: '/images/home/category-pasta.png', label: 'Pasta' },
  { value: '/images/home/category-burgers.png', label: 'Hamburguesa' },
] as const;

export interface CatalogSnapshot {
  readonly categories: readonly Category[];
  readonly products: readonly Product[];
  readonly confirmedAt: number;
}
export type CatalogPhase = 'idle' | 'loading' | 'refreshing' | 'ready' | 'error' | 'invalidated';
export interface CatalogState {
  readonly snapshot: CatalogSnapshot | null;
  readonly phase: CatalogPhase;
  readonly error: string;
  readonly unverified: readonly string[];
  readonly checking: readonly string[];
}
export interface ProductDetailState {
  readonly status: 'loading' | 'ready' | 'not-found' | 'invalid' | 'legacy' | 'error';
  readonly message?: string;
}
