import { inject, Injectable, Injector } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, defer, EMPTY, finalize, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { CreateProductRequest, Product, ProductFilters, ProductMutationResponse, ProductResponse, ProductsResponse, PRODUCT_IMAGE_OPTIONS, UpdateProductRequest } from '../interfaces/product.interface';
import { validProductPrice } from '../validators/product.validators';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const allowedImage = (image: unknown): image is string => PRODUCT_IMAGE_OPTIONS.some(option => option.value === image);
const invalid = (status = 400) => new HttpErrorResponse({ status, statusText: 'Contrato de productos no válido' });

function readProduct(value: unknown): Product {
  if (!object(value) || Object.keys(value).length !== 9 || !validId(value['id']) || !validId(value['categoryId']) ||
      !['name', 'description'].every(key => typeof value[key] === 'string' && (value[key] as string).trim()) ||
      !validProductPrice(value['price']) || !allowedImage(value['image']) ||
      !['active', 'available', 'featured'].every(key => typeof value[key] === 'boolean')) throw invalid(502);
  return Object.freeze({ id: value['id'], name: value['name'] as string, description: value['description'] as string,
    price: value['price'], image: value['image'], categoryId: value['categoryId'], active: value['active'] as boolean,
    available: value['available'] as boolean, featured: value['featured'] as boolean });
}

function readList(value: unknown, filters: ProductFilters = {}): ProductsResponse {
  if (!object(value) || value['ok'] !== true || !Array.isArray(value['products'])) throw invalid(502);
  const products = value['products'].map(readProduct);
  if (new Set(products.map(product => product.id.toLowerCase())).size !== products.length || products.some(product =>
    (filters.category !== undefined && product.categoryId.toLowerCase() !== filters.category.toLowerCase()) ||
    (filters.active !== undefined && product.active !== filters.active) ||
    (filters.available !== undefined && product.available !== filters.available))) throw invalid(502);
  return { ok: true, products: Object.freeze(products) };
}

function readOne(value: unknown, id?: string, expected?: UpdateProductRequest): ProductResponse {
  if (!object(value) || value['ok'] !== true) throw invalid(502);
  const product = readProduct(value['product']);
  if ((id && product.id.toLowerCase() !== id.toLowerCase()) || (expected && Object.entries(expected).some(([key, entry]) =>
    key === 'categoryId' ? product.categoryId.toLowerCase() !== (entry as string).toLowerCase() : product[key as keyof Product] !== entry))) throw invalid(502);
  return { ok: true, product };
}

function readMutation(value: unknown, id?: string, expected?: UpdateProductRequest): ProductMutationResponse {
  const result = readOne(value, id, expected);
  if (!object(value) || typeof value['msg'] !== 'string' || !value['msg'].trim()) throw invalid(502);
  return { ...result, msg: value['msg'] };
}

function bodyFor(input: unknown, create: boolean): UpdateProductRequest {
  const required = ['name', 'description', 'price', 'image', 'categoryId'];
  if (!object(input) || !Object.keys(input).length || Object.keys(input).some(key => ![...required, 'active', 'available', 'featured'].includes(key)) ||
      (create && required.some(key => !Object.hasOwn(input, key)))) throw invalid();
  const body: UpdateProductRequest = {};
  for (const key of ['name', 'description'] as const) if (Object.hasOwn(input, key)) {
    if (typeof input[key] !== 'string' || !input[key].trim()) throw invalid();
    body[key] = input[key].trim();
  }
  if (Object.hasOwn(input, 'price')) {
    if (!validProductPrice(input['price'])) throw invalid();
    body.price = input['price'];
  }
  if (Object.hasOwn(input, 'categoryId')) {
    if (!validId(input['categoryId'])) throw invalid();
    body.categoryId = input['categoryId'];
  }
  if (Object.hasOwn(input, 'image')) {
    if (!allowedImage(input['image'])) throw invalid();
    body.image = input['image'];
  }
  for (const key of ['active', 'available', 'featured'] as const) if (Object.hasOwn(input, key)) {
    if (typeof input[key] !== 'boolean') throw invalid();
    body[key] = input[key];
  }
  return body;
}

function paramsFor(filters: unknown): HttpParams {
  if (!object(filters) || Object.keys(filters).some(key => !['category', 'active', 'available'].includes(key))) throw invalid();
  let params = new HttpParams();
  if (Object.hasOwn(filters, 'category')) {
    if (!validId(filters['category'])) throw invalid();
    params = params.set('category', filters['category']);
  }
  for (const key of ['active', 'available'] as const) if (Object.hasOwn(filters, key)) {
    if (typeof filters[key] !== 'boolean') throw invalid();
    params = params.set(key, String(filters[key]));
  }
  return params;
}

@Injectable({ providedIn: 'root' })
export class ProductApiService {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly publicUrl = `${environment.apiUrl}/products`;
  private readonly adminUrl = `${environment.apiUrl}/admin/products`;
  private pendingWrite: { generation: number } | null = null;

  getProducts(categoryId?: string): Observable<ProductsResponse> {
    return defer(() => {
      const filters: ProductFilters = categoryId === undefined ? {} : { category: categoryId };
      return this.http.get<unknown>(this.publicUrl, { params: paramsFor(filters) }).pipe(map(value => readList(value, { ...filters, active: true })));
    });
  }

  getProductById(id: string): Observable<ProductResponse> {
    return defer(() => {
      if (!validId(id)) throw invalid();
      return this.http.get<unknown>(`${this.publicUrl}/${id}`).pipe(map(value => {
        const result = readOne(value, id);
        if (!result.product.active) throw invalid(502);
        return result;
      }));
    });
  }

  getAdminProducts(filters: ProductFilters = {}): Observable<ProductsResponse> {
    return this.admin(() => {
      const params = paramsFor(filters);
      const expected = { ...filters };
      return this.http.get<unknown>(this.adminUrl, { params }).pipe(map(value => readList(value, expected)));
    });
  }

  getAdminProductById(id: string): Observable<ProductResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.get<unknown>(`${this.adminUrl}/${id}`).pipe(map(value => readOne(value, id)));
    });
  }

  createProduct(data: CreateProductRequest): Observable<ProductMutationResponse> {
    return this.admin(() => {
      const body = bodyFor(data, true);
      return this.http.post<unknown>(this.adminUrl, body).pipe(map(value => readMutation(value, undefined,
        { ...body, active: body.active ?? true, available: body.available ?? true, featured: body.featured ?? false })));
    }, true);
  }

  updateProduct(id: string, changes: UpdateProductRequest): Observable<ProductMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      const body = bodyFor(changes, false);
      return this.http.patch<unknown>(`${this.adminUrl}/${id}`, body).pipe(map(value => readMutation(value, id, body)));
    }, true);
  }

  deactivateProduct(id: string): Observable<ProductMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.delete<unknown>(`${this.adminUrl}/${id}`).pipe(map(value => readMutation(value, id, { active: false })));
    }, true);
  }

  reactivateProduct(id: string): Observable<ProductMutationResponse> { return this.updateProduct(id, { active: true }); }

  private admin<T>(operation: () => Observable<T>, write = false): Observable<T> {
    return defer(() => {
      const auth = this.injector.get(AuthService);
      const snapshot = auth.authenticationSnapshot();
      if (!snapshot) return throwError(() => invalid(401));
      if (snapshot.user.role !== 'ADMIN_ROLE') return throwError(() => invalid(403));
      if (write && this.pendingWrite?.generation === snapshot.generation) return throwError(() => invalid(409));
      const owner = { generation: snapshot.generation };
      if (write) this.pendingWrite = owner;
      const current = () => auth.isCurrent(snapshot.generation) && auth.user()?.id === snapshot.user.id;
      return defer(operation).pipe(
        mergeMap(value => current() ? of(value) : EMPTY),
        catchError((error: unknown) => current() ? throwError(() => error) : EMPTY),
        finalize(() => { if (write && this.pendingWrite === owner) this.pendingWrite = null; }),
      );
    });
  }
}
