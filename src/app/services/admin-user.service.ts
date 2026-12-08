import { inject, Injectable, Injector } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, defer, EMPTY, finalize, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { AdminUserDto, AdminUserFilters, UpdateUserRequest, UserMutationResponse, UserResponse, UsersResponse } from '../interfaces/user.interface';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const invalid = (status = 400) => new HttpErrorResponse({ status, statusText: status === 502 ? 'Respuesta de usuarios no válida' : 'Solicitud de usuarios no válida' });
const keysAre = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function readUser(value: unknown): AdminUserDto {
  if (!object(value) || !keysAre(value, ['id', 'firstName', 'lastName', 'email', 'phone', 'role', 'active']) || !validId(value['id']) ||
      !['firstName', 'lastName', 'email', 'phone'].every(key => typeof value[key] === 'string' && (value[key] as string).trim() !== '') ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value['email'] as string) || typeof value['active'] !== 'boolean' ||
      (value['role'] !== 'CLIENT_ROLE' && value['role'] !== 'ADMIN_ROLE')) throw invalid(502);
  return Object.freeze({ id: value['id'], firstName: value['firstName'] as string, lastName: value['lastName'] as string,
    email: value['email'] as string, phone: value['phone'] as string, role: value['role'], active: value['active'] });
}

function filtersFor(input: unknown): AdminUserFilters {
  if (!object(input) || Object.keys(input).some(key => !['q', 'role', 'active'].includes(key))) throw invalid();
  const filters: AdminUserFilters = {};
  if (Object.hasOwn(input, 'q')) {
    if (typeof input['q'] !== 'string' || [...input['q'].trim()].length > 100) throw invalid();
    if (input['q'].trim()) filters.q = input['q'].trim();
  }
  if (Object.hasOwn(input, 'role')) {
    if (input['role'] !== 'CLIENT_ROLE' && input['role'] !== 'ADMIN_ROLE') throw invalid();
    filters.role = input['role'];
  }
  if (Object.hasOwn(input, 'active')) {
    if (typeof input['active'] !== 'boolean') throw invalid();
    filters.active = input['active'];
  }
  return filters;
}

function bodyFor(input: UpdateUserRequest): UpdateUserRequest {
  if (!object(input) || !Object.keys(input).length || Object.keys(input).some(key => !['firstName', 'lastName', 'phone', 'active'].includes(key))) throw invalid();
  const body: { firstName?: string; lastName?: string; phone?: string; active?: boolean } = {};
  for (const key of ['firstName', 'lastName', 'phone'] as const) if (Object.hasOwn(input, key)) {
    if (typeof input[key] !== 'string' || !input[key].trim()) throw invalid();
    body[key] = input[key].trim();
  }
  if (Object.hasOwn(input, 'active')) {
    if (typeof input['active'] !== 'boolean') throw invalid();
    body.active = input['active'];
  }
  return body;
}

function readOne(value: unknown, id: string, expected?: UpdateUserRequest): UserResponse | UserMutationResponse {
  if (!object(value) || value['ok'] !== true || !keysAre(value, expected ? ['ok', 'msg', 'user'] : ['ok', 'user'])) throw invalid(502);
  const user = readUser(value['user']);
  if (user.id.toLowerCase() !== id.toLowerCase()) throw invalid(502);
  if (!expected) return { ok: true, user };
  if (user.role !== 'CLIENT_ROLE' || Object.entries(expected).some(([key, entry]) => user[key as keyof AdminUserDto] !== entry) ||
      typeof value['msg'] !== 'string' || !value['msg'].trim()) throw invalid(502);
  return { ok: true, msg: value['msg'], user };
}

@Injectable({
  providedIn: 'root',
})
export class AdminUserService {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly url = `${environment.apiUrl}/admin/users`;
  private pendingWrite: { generation: number } | null = null;

  getUsers(input: AdminUserFilters = {}): Observable<UsersResponse> {
    return this.admin(() => {
      const filters = filtersFor(input);
      let params = new HttpParams();
      if (filters.q) params = params.set('q', filters.q);
      if (filters.role) params = params.set('role', filters.role);
      if (filters.active !== undefined) params = params.set('active', String(filters.active));
      return this.http.get<unknown>(this.url, { params }).pipe(map(value => {
        if (!object(value) || !keysAre(value, ['ok', 'users']) || value['ok'] !== true || !Array.isArray(value['users'])) throw invalid(502);
        const users = value['users'].map(readUser);
        if (new Set(users.map(user => user.id.toLowerCase())).size !== users.length ||
            users.some(user => (filters.role !== undefined && user.role !== filters.role) || (filters.active !== undefined && user.active !== filters.active))) throw invalid(502);
        // El servidor realiza la búsqueda y el ordenamiento; no repetirlos localmente.
        return { ok: true, users: Object.freeze(users) };
      }));
    });
  }

  getUserById(id: string): Observable<UserResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.get<unknown>(`${this.url}/${id}`).pipe(map(value => readOne(value, id)));
    });
  }

  updateUser(id: string, input: UpdateUserRequest): Observable<UserMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      const body = bodyFor(input);
      return this.http.patch<unknown>(`${this.url}/${id}`, body).pipe(map(value => readOne(value, id, body) as UserMutationResponse));
    }, true);
  }

  deactivateUser(id: string): Observable<UserMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.delete<unknown>(`${this.url}/${id}`).pipe(map(value => readOne(value, id, { active: false }) as UserMutationResponse));
    }, true);
  }

  reactivateUser(id: string): Observable<UserMutationResponse> { return this.updateUser(id, { active: true }); }

  private admin<T>(operation: () => Observable<T>, write = false): Observable<T> {
    return defer(() => {
      const auth = this.injector.get(AuthService), snapshot = auth.authenticationSnapshot();
      if (!snapshot) return throwError(() => invalid(401));
      if (snapshot.user.role !== 'ADMIN_ROLE') return throwError(() => invalid(403));
      if (write && this.pendingWrite?.generation === snapshot.generation) return throwError(() => invalid(409));
      const owner = { generation: snapshot.generation };
      if (write) this.pendingWrite = owner;
      const current = () => auth.isCurrent(snapshot.generation) && auth.user()?.id === snapshot.user.id && auth.role() === 'ADMIN_ROLE';
      return defer(operation).pipe(
        mergeMap(value => current() ? of(value) : EMPTY),
        catchError((error: unknown) => current() ? throwError(() => error) : EMPTY),
        finalize(() => { if (this.pendingWrite === owner) this.pendingWrite = null; }),
      );
    });
  }
}
