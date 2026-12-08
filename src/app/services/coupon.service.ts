import { inject, Injectable, Injector } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, defer, EMPTY, finalize, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';
import { CouponDto, CouponFilters, CouponMutationResponse, CouponResponse, CouponsResponse, CreateCouponRequest, UpdateCouponRequest } from '../interfaces/coupon.interface';
import { checkedCouponStatus, isCouponStatus, isDiscountType, normalizeCouponCode, parseCouponDate,
  validCouponDescription, validCouponPeriod, validCouponValue, validMinimumAmount } from '../validators/coupon.validators';

const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v);
const invalid = (status = 400) => new HttpErrorResponse({ status, statusText: status === 502 ? 'Respuesta de cupones no válida' : 'Solicitud de cupones no válida' });
const keysAre = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

function readCoupon(v: unknown, at: string): CouponDto {
  if (!object(v) || !keysAre(v, ['id', 'code', 'description', 'discountType', 'value', 'startDate', 'endDate', 'minimumAmount', 'active', 'status']) ||
      !validId(v['id']) || typeof v['code'] !== 'string' || normalizeCouponCode(v['code']) !== v['code'] ||
      !validCouponDescription(v['description']) || v['description'].trim() !== v['description'] ||
      !isDiscountType(v['discountType']) || !validCouponValue(v['discountType'], v['value']) ||
      !validMinimumAmount(v['minimumAmount']) || !validCouponPeriod(v['startDate'], v['endDate']) ||
      typeof v['active'] !== 'boolean' || !isCouponStatus(v['status'])) throw invalid(502);
  const coupon: CouponDto = { id: v['id'], code: v['code'], description: v['description'],
    discountType: v['discountType'], value: v['value'], startDate: v['startDate'] as string,
    endDate: v['endDate'] as string, minimumAmount: v['minimumAmount'], active: v['active'], status: v['status'] };
  if (checkedCouponStatus(coupon, at) !== coupon.status) throw invalid(502);
  return Object.freeze(coupon);
}

function filtersFor(v: unknown): CouponFilters {
  if (!object(v) || Object.keys(v).some(k => !['q', 'discountType', 'active', 'status'].includes(k))) throw invalid();
  const filters: CouponFilters = {};
  if (Object.hasOwn(v, 'q')) {
    if (typeof v['q'] !== 'string' || [...v['q'].trim()].length > 100) throw invalid();
    if (v['q'].trim()) filters.q = v['q'].trim();
  }
  if (Object.hasOwn(v, 'discountType')) { if (!isDiscountType(v['discountType'])) throw invalid(); filters.discountType = v['discountType']; }
  if (Object.hasOwn(v, 'active')) { if (typeof v['active'] !== 'boolean') throw invalid(); filters.active = v['active']; }
  if (Object.hasOwn(v, 'status')) { if (!isCouponStatus(v['status'])) throw invalid(); filters.status = v['status']; }
  return filters;
}

function bodyFor(v: unknown, create: boolean): CreateCouponRequest | UpdateCouponRequest {
  const required = ['code', 'description', 'discountType', 'value', 'startDate', 'endDate'];
  const allowed = [...required.filter(k => create || k !== 'code'), 'minimumAmount', 'active'];
  if (!object(v) || !Object.keys(v).length || Object.keys(v).some(k => !allowed.includes(k)) ||
      (create && required.some(k => !Object.hasOwn(v, k)))) throw invalid();
  const body: Record<string, unknown> = {};
  if (Object.hasOwn(v, 'code')) { const code = normalizeCouponCode(v['code']); if (!code) throw invalid(); body['code'] = code; }
  if (Object.hasOwn(v, 'description')) {
    if (!validCouponDescription(v['description'])) throw invalid(); body['description'] = v['description'].trim();
  }
  if (Object.hasOwn(v, 'discountType')) { if (!isDiscountType(v['discountType'])) throw invalid(); body['discountType'] = v['discountType']; }
  if (Object.hasOwn(v, 'value')) {
    if (!validCouponValue(v['discountType'] ?? 'FIXED_AMOUNT', v['value'])) throw invalid(); body['value'] = v['value'];
  }
  for (const key of ['startDate', 'endDate'] as const) if (Object.hasOwn(v, key)) {
    if (!parseCouponDate(v[key])) throw invalid(); body[key] = v[key];
  }
  if (Object.hasOwn(v, 'startDate') && Object.hasOwn(v, 'endDate') && !validCouponPeriod(v['startDate'], v['endDate'])) throw invalid();
  if (Object.hasOwn(v, 'minimumAmount')) { if (!validMinimumAmount(v['minimumAmount'])) throw invalid(); body['minimumAmount'] = v['minimumAmount']; }
  if (Object.hasOwn(v, 'active')) { if (typeof v['active'] !== 'boolean') throw invalid(); body['active'] = v['active']; }
  return body as unknown as CreateCouponRequest | UpdateCouponRequest;
}

function readOne(v: unknown, id?: string, expected?: UpdateCouponRequest | CreateCouponRequest): CouponResponse | CouponMutationResponse {
  if (!object(v) || !keysAre(v, expected ? ['ok', 'msg', 'coupon', 'evaluatedAt'] : ['ok', 'coupon', 'evaluatedAt']) ||
      v['ok'] !== true || !parseCouponDate(v['evaluatedAt'])) throw invalid(502);
  const evaluatedAt = v['evaluatedAt'] as string, coupon = readCoupon(v['coupon'], evaluatedAt);
  if ((id && coupon.id.toLowerCase() !== id.toLowerCase()) ||
      (expected && Object.entries(expected).some(([k, entry]) => coupon[k as keyof CouponDto] !== entry))) throw invalid(502);
  if (!expected) return { ok: true, coupon, evaluatedAt };
  if (typeof v['msg'] !== 'string' || !v['msg'].trim()) throw invalid(502);
  return { ok: true, msg: v['msg'], coupon, evaluatedAt };
}

@Injectable({ providedIn: 'root' })
export class CouponService {
  private readonly http = inject(HttpClient);
  private readonly injector = inject(Injector);
  private readonly url = environment.apiUrl + '/admin/coupons';
  private pendingWrite: { generation: number } | null = null;

  getCoupons(input: CouponFilters = {}): Observable<CouponsResponse> {
    return this.admin(() => {
      const filters = filtersFor(input);
      let params = new HttpParams();
      for (const [key, value] of Object.entries(filters)) params = params.set(key, String(value));
      return this.http.get<unknown>(this.url, { params }).pipe(map(v => {
        if (!object(v) || !keysAre(v, ['ok', 'coupons', 'evaluatedAt']) || v['ok'] !== true ||
            !parseCouponDate(v['evaluatedAt']) || !Array.isArray(v['coupons'])) throw invalid(502);
        const evaluatedAt = v['evaluatedAt'] as string, coupons = v['coupons'].map(coupon => readCoupon(coupon, evaluatedAt));
        if (new Set(coupons.map(c => c.id.toLowerCase())).size !== coupons.length ||
            new Set(coupons.map(c => c.code)).size !== coupons.length || coupons.some(c =>
            (filters.discountType !== undefined && c.discountType !== filters.discountType) ||
            (filters.active !== undefined && c.active !== filters.active) || (filters.status !== undefined && c.status !== filters.status))) throw invalid(502);
        return { ok: true, coupons: Object.freeze(coupons), evaluatedAt };
      }));
    });
  }

  getCouponById(id: string): Observable<CouponResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.get<unknown>(this.url + '/' + id).pipe(map(v => readOne(v, id)));
    });
  }

  createCoupon(input: CreateCouponRequest): Observable<CouponMutationResponse> {
    return this.admin(() => {
      const body = bodyFor(input, true) as CreateCouponRequest, expected = { minimumAmount: 0, active: true, ...body };
      return this.http.post<unknown>(this.url, body).pipe(map(v => readOne(v, undefined, expected) as CouponMutationResponse));
    }, true);
  }
  
  updateCoupon(id: string, input: UpdateCouponRequest): Observable<CouponMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      const body = bodyFor(input, false) as UpdateCouponRequest;
      return this.http.patch<unknown>(this.url + '/' + id, body).pipe(map(v => readOne(v, id, body) as CouponMutationResponse));
    }, true);
  }

  deactivateCoupon(id: string): Observable<CouponMutationResponse> {
    return this.admin(() => {
      if (!validId(id)) throw invalid();
      return this.http.delete<unknown>(this.url + '/' + id).pipe(map(v => readOne(v, id, { active: false }) as CouponMutationResponse));
    }, true);
  }

  reactivateCoupon(id: string): Observable<CouponMutationResponse> { return this.updateCoupon(id, { active: true }); }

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
