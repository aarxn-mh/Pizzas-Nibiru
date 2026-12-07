export interface CategoryDto {
  id: string;
  name: string;
  description: string;
  image: string;
  active: boolean;
}

export interface CreateCategoryRequest {
  name: string;
  description: string;
  image: string;
  active?: boolean;
}

export type UpdateCategoryRequest = Partial<CreateCategoryRequest>;
export interface CategoryResponse { ok: true; category: CategoryDto; }
export interface CategoryListResponse { ok: true; categories: CategoryDto[]; }
export interface CategoryWriteResponse extends CategoryResponse { msg: string; }
export interface CategoryErrorResponse { ok: false; msg: string; }

export type CategoryResult = CategoryResponse | CategoryListResponse | CategoryWriteResponse | CategoryErrorResponse;
