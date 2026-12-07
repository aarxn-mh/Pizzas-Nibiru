export interface Category {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly image: string;
  readonly active: boolean;
}

export interface CreateCategoryRequest { name: string; description: string; image: string; active?: boolean; }
export type UpdateCategoryRequest = Partial<CreateCategoryRequest>;
export interface CategoriesResponse { ok: true; categories: readonly Category[]; }
export interface CategoryResponse { ok: true; category: Category; }
export interface CategoryMutationResponse extends CategoryResponse { msg: string; }

export const CATEGORY_IMAGE_OPTIONS = [
  { value: '/images/home/category-burgers.png', label: 'Hamburguesas' },
  { value: '/images/home/category-salads.png', label: 'Ensaladas' },
  { value: '/images/home/category-pasta.png', label: 'Pastas' },
  { value: '/images/home/category-pizza.png', label: 'Pizzas' },
  { value: '/images/home/category-breakfast.png', label: 'Desayunos' },
  { value: '/images/home/category-soups.png', label: 'Sopas' },
] as const;
