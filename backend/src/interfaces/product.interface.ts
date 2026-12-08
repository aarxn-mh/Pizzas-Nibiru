export interface ProductDto {
  id: string;
  name: string;
  description: string;
  price: number;
  image: string;
  categoryId: string;
  available: boolean;
  active: boolean;
  featured: boolean;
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
export interface ProductResponse { ok: true; product: ProductDto; }
export interface ProductListResponse { ok: true; products: ProductDto[]; }
export interface ProductWriteResponse extends ProductResponse { msg: string; }
export interface ProductErrorResponse { ok: false; msg: string; }
export type ProductResult = ProductResponse | ProductListResponse | ProductWriteResponse | ProductErrorResponse;
