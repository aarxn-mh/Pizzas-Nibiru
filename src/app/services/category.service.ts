import { Injectable } from '@angular/core';
import { inject, Injector } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, defer, EMPTY, finalize, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { Category, CreateCategoryRequest, UpdateCategoryRequest, CategoriesResponse, CategoryResponse, CategoryMutationResponse, CATEGORY_IMAGE_OPTIONS } from '../interfaces/category.interface';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const allowedImage = (value: unknown): value is string => CATEGORY_IMAGE_OPTIONS.some(option => option.value === value);
const invalid = (status = 400) => new HttpErrorResponse({ status, statusText: status === 502 ? 'Respuesta de categorías no válida' : 'Solicitud de categorías no válida' });

function readCategory(value: unknown): Category {
  if (!object(value) || Object.keys(value).length !== 5 || !validId(value['id']) ||
      !['name', 'description'].every(key => typeof value[key] === 'string' && (value[key] as string).trim() !== '') ||
      !allowedImage(value['image']) || typeof value['active'] !== 'boolean') throw invalid(502);
  
      return Object.freeze({ id: value['id'], name: value['name'] as string, description: value['description'] as string,
    image: value['image'], active: value['active'] });
}

function readList(value: unknown, active?: boolean): CategoriesResponse {
  if (!object(value) || value['ok'] !== true || !Array.isArray(value['categories'])) throw invalid(502);
  
  const categories = value['categories'].map(readCategory);
  
  if (new Set(categories.map(category => category.id.toLowerCase())).size !== categories.length ||
      (active !== undefined && categories.some(category => category.active !== active))) throw invalid(502);
  return { ok: true, categories: Object.freeze(categories) };
}

function readOne(value: unknown, id?: string, mutation = false, expected?: UpdateCategoryRequest): CategoryMutationResponse | CategoryResponse {
  if (!object(value) || value['ok'] !== true) throw invalid(502);
  
  const category = readCategory(value['category']);
  
  if ((id && category.id.toLowerCase() !== id.toLowerCase()) ||
      (expected && Object.entries(expected).some(([key, entry]) => category[key as keyof Category] !== entry))) throw invalid(502);
  if (!mutation) return { ok: true, category };
  if (typeof value['msg'] !== 'string' || !value['msg'].trim()) throw invalid(502);
  return { ok: true, msg: value['msg'], category };
}

function bodyFor(input: unknown, create: boolean): UpdateCategoryRequest {
  const fields = ['name', 'description', 'image', 'active'];
  if (!object(input) || !Object.keys(input).length || Object.keys(input).some(key => !fields.includes(key)) ||
      (create && ['name', 'description', 'image'].some(key => !Object.hasOwn(input, key)))) throw invalid();
  
      const body: UpdateCategoryRequest = {};
  for (const key of ['name', 'description'] as const) if (Object.hasOwn(input, key)) {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) throw invalid();
    body[key] = value.trim();
  }
  
  if (Object.hasOwn(input, 'image')) {
    if (!allowedImage(input['image'])) throw invalid();
    body.image = input['image'];
  }
  
  if (Object.hasOwn(input, 'active')) {
    if (typeof input['active'] !== 'boolean') throw invalid();
    body.active = input['active'];
  }
  return body;
}

@Injectable({
  providedIn: 'root',
})
export class CategoryService {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly publicUrl = `${environment.apiUrl}/categories`;
  private readonly adminUrl = `${environment.apiUrl}/admin/categories`;
  private pendingWrite: { generation: number } | null = null;

  getCategories(): Observable<CategoriesResponse> {
    return this.http.get<unknown>(this.publicUrl).pipe(map(value => readList(value, true)));
  }

  getCategoryById(id: string): Observable<CategoryResponse> {
    return defer(() => {
      if (!validId(id)) return throwError(() => invalid());
      return this.http.get<unknown>(`${this.publicUrl}/${id}`).pipe(map(value => {
        const result = readOne(value, id);
        if (!result.category.active) throw invalid(502);
        return result;
      }));
    });
  }

  getAdminCategories(active?: boolean): Observable<CategoriesResponse> {
    return this.admin(() => {
      if (active !== undefined && typeof active !== 'boolean') throw invalid();
      const params = active === undefined ? new HttpParams() : new HttpParams().set('active', String(active));
      return this.http.get<unknown>(this.adminUrl, { params }).pipe(map(value => readList(value, active)));
    });
  }

  getAdminCategoryById(id: string): Observable<CategoryResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.get<unknown>(`${this.adminUrl}/${id}`).pipe(map(value => readOne(value, id)));
    });
  }

  createCategory(data: CreateCategoryRequest): Observable<CategoryMutationResponse> {
    return this.admin(() => {
      const body = bodyFor(data, true);
      return this.http.post<unknown>(this.adminUrl, body).pipe(map(value =>
        readOne(value, undefined, true, { ...body, active: body.active ?? true }) as CategoryMutationResponse));
    }, true);
  }

  updateCategory(id: string, changes: UpdateCategoryRequest): Observable<CategoryMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      const body = bodyFor(changes, false);
      return this.http.patch<unknown>(`${this.adminUrl}/${id}`, body).pipe(map(value => readOne(value, id, true, body) as CategoryMutationResponse));
    }, true);
  }

  deactivateCategory(id: string): Observable<CategoryMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.delete<unknown>(`${this.adminUrl}/${id}`).pipe(map(value =>
        readOne(value, id, true, { active: false }) as CategoryMutationResponse));
    }, true);
  }

  reactivateCategory(id: string): Observable<CategoryMutationResponse> {
    return this.updateCategory(id, { active: true });
  }

  private admin<T>(operation: () => Observable<T>, write = false): Observable<T> {
    return defer(() => {
      const auth = this.injector.get(AuthService);
      const snapshot = auth.authenticationSnapshot();
      if (!snapshot) return throwError(() => invalid(401));
      if (snapshot.user.role !== 'ADMIN_ROLE') return throwError(() => invalid(403));
      if (write && this.pendingWrite?.generation === snapshot.generation) return throwError(() => invalid(409));
      const owner = { generation: snapshot.generation };
      if (write) this.pendingWrite = owner;
      return defer(operation).pipe(
        mergeMap(value => auth.isCurrent(snapshot.generation) && auth.user()?.id === snapshot.user.id ? of(value) : EMPTY),
        catchError((error: unknown) => auth.isCurrent(snapshot.generation) ? throwError(() => error) : EMPTY),
        finalize(() => { if (write && this.pendingWrite === owner) this.pendingWrite = null; }),
      );
    });
  }
}
