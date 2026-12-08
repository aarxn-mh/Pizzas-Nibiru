import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { Observable } from 'rxjs';
import { CouponService } from './coupon.service';
import { AuthService } from './auth.service';
import { authInterceptor } from '../interceptors/auth.interceptor';
import { environment } from '../../environments/environment';
import { CouponDto, CreateCouponRequest } from '../interfaces/coupon.interface';

describe('CouponService', () => {
  let service: CouponService, auth: AuthService, http: HttpTestingController;
  const api = environment.apiUrl, url = api + '/admin/coupons', at = '2027-01-15T18:30:00.000Z';
  const admin = { id: 'a'.repeat(24), firstName: 'Ana', lastName: 'Admin', email: 'a@example.com', phone: '123', role: 'ADMIN_ROLE' };
  const coupon: CouponDto = { id: 'b'.repeat(24), code: 'NIBIRU10', description: 'Prueba', discountType: 'PERCENTAGE', value: 10,
    startDate: '2000-01-01T00:00:00.000Z', endDate: '2100-01-01T00:00:00.000Z', minimumAmount: 0, active: true, status: 'CURRENT' };
  const body: CreateCouponRequest = { code: coupon.code, description: coupon.description, discountType: coupon.discountType,
    value: coupon.value, startDate: coupon.startDate, endDate: coupon.endDate };
  const one = (changes = {}) => ({ ok: true, coupon: { ...coupon, ...changes }, evaluatedAt: at });
  const mutation = (changes = {}) => ({ ...one(changes), msg: 'Confirmado' });
  function login(role = 'ADMIN_ROLE', token = 'demo') {
    auth.login({ email: admin.email, password: 'demo' }).subscribe();
    http.expectOne(api + '/auth/login').flush({ ok: true, token, expiresIn: 1800, user: { ...admin, role } });
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); auth = TestBed.inject(AuthService); service = TestBed.inject(CouponService); login();
  });
  afterEach(() => { http.verify(); vi.restoreAllMocks(); });
  it('should be created and reads the real list preserving server order', () => {
    expect(service).toBeTruthy(); let result: any;
    service.getCoupons().subscribe(value => result = value);
    const request = http.expectOne(url); expect(request.request.headers.get('Authorization')).toBe('Bearer demo');
    const other = { ...coupon, id: 'c'.repeat(24), code: 'AAA' };
    request.flush({ ok: true, coupons: [coupon, other], evaluatedAt: at });
    expect(result.coupons.map((c: CouponDto) => c.code)).toEqual(['NIBIRU10', 'AAA']);
    expect(Object.isFrozen(result.coupons)).toBe(true); expect(Object.isFrozen(result.coupons[0])).toBe(true);
  });
  it('serializes all filters with HttpParams and preserves false', () => {
    service.getCoupons({ q: ' nibiru ', discountType: 'PERCENTAGE', active: false, status: 'INACTIVE' }).subscribe();
    const request = http.expectOne(r => r.url === url);
    expect(request.request.params.keys().sort()).toEqual(['q', 'discountType', 'active', 'status'].sort());
    expect(request.request.params.get('active')).toBe('false'); expect(request.request.params.get('q')).toBe('nibiru');
    request.flush({ ok: true, coupons: [{ ...coupon, active: false, status: 'INACTIVE' }], evaluatedAt: at });
    service.getCoupons({ q: ' ' }).subscribe(); const empty = http.expectOne(url); expect(empty.request.params.has('q')).toBe(false);
    empty.flush({ ok: true, coupons: [], evaluatedAt: at });
  });
  for (const filters of [{ unknown: true }, { active: 'false' }, { q: ['a', 'b'] }, { q: {} }, { q: '🔭'.repeat(101) },
    { discountType: 'percent' }, { status: 'current' }, { status: ['CURRENT', 'CURRENT'] }]) {
    it('rejects invalid filters ' + JSON.stringify(filters), () => {
      let status; service.getCoupons(filters as any).subscribe({ error: e => status = e.status });
      expect(status).toBe(400); http.expectNone(r => r.url === url);
    });
  }
  for (const changes of [{ id: 'bad' }, { code: 'nibiru10' }, { code: 'ß123' }, { description: ' ' }, { description: 'x'.repeat(501) },
    { value: '10' }, { value: 0 }, { value: 100.01 }, { value: 0.001 }, { minimumAmount: '0' }, { minimumAmount: -1 },
    { active: 'true' }, { status: 'EXPIRED' }, { status: 'INVALID' }, { startDate: '2000-02-30T00:00:00.000Z' },
    { endDate: coupon.startDate }, { valueUnits: 1000 }, { _id: coupon.id }, { __v: 0 }]) {
    it('rejects malformed DTO ' + JSON.stringify(changes), () => {
      let status; service.getCouponById(coupon.id).subscribe({ error: e => status = e.status });
      http.expectOne(url + '/' + coupon.id).flush(one(changes)); expect(status).toBe(502);
    });
  }
  for (const evaluatedAt of ['', '2027-01-15', '2027-02-30T00:00:00.000Z', '2027-01-15T18:30:00Z']) {
    it('rejects evaluatedAt ' + evaluatedAt, () => {
      let status; service.getCoupons().subscribe({ error: e => status = e.status });
      http.expectOne(url).flush({ ok: true, coupons: [], evaluatedAt }); expect(status).toBe(502);
    });
  }
  for (const bad of [
    { ok: true, coupons: [coupon, coupon], evaluatedAt: at },
    { ok: true, coupons: [{ ...coupon, status: 'INACTIVE' }], evaluatedAt: at },
    { ok: true, coupons: [coupon], evaluatedAt: at, extra: true },
  ]) it('rejects invalid list contract', () => {
    let status; service.getCoupons().subscribe({ error: e => status = e.status }); http.expectOne(url).flush(bad); expect(status).toBe(502);
  });
  it('rejects a list that contradicts active or temporal filters', () => {
    let status; service.getCoupons({ active: false, status: 'INACTIVE' }).subscribe({ error: e => status = e.status });
    http.expectOne(r => r.url === url).flush({ ok: true, coupons: [coupon], evaluatedAt: at }); expect(status).toBe(502);
  });
  it('creates normalized data and confirms defaults', () => {
    service.createCoupon({ ...body, code: ' nibiru10 ', description: ' Prueba ' }).subscribe();
    const request = http.expectOne(url); expect(request.request.method).toBe('POST'); expect(request.request.body).toEqual(body);
    request.flush(mutation());
  });
  it('sends only allowed patch fields, preserves instants and uses DELETE without body', () => {
    const startDate = '2001-01-01T12:34:56.789Z';
    service.updateCoupon(coupon.id, { startDate }).subscribe();
    const patch = http.expectOne(url + '/' + coupon.id); expect(patch.request.body).toEqual({ startDate }); patch.flush(mutation({ startDate }));
    service.deactivateCoupon(coupon.id).subscribe();
    const deletion = http.expectOne(url + '/' + coupon.id); expect(deletion.request.method).toBe('DELETE'); expect(deletion.request.body).toBeNull();
    deletion.flush(mutation({ active: false, status: 'INACTIVE' }));
    service.reactivateCoupon(coupon.id).subscribe();
    const reactivation = http.expectOne(url + '/' + coupon.id); expect(reactivation.request.body).toEqual({ active: true }); reactivation.flush(mutation());
  });
  for (const changes of [{}, { code: 'OTRO' }, { id: coupon.id }, { valueUnits: 10 }, { status: 'CURRENT' }, { evaluatedAt: at },
    { value: '10' }, { active: 'false' }, { minimumAmount: -1 }, { discountType: 'PERCENTAGE', value: 100.01 }, { endDate: 'bad' }]) {
    it('rejects invalid PATCH ' + JSON.stringify(changes), () => {
      let status; service.updateCoupon(coupon.id, changes as any).subscribe({ error: e => status = e.status });
      expect(status).toBe(400); http.expectNone(url + '/' + coupon.id);
    });
  }
  for (const id of ['bad', 'x'.repeat(24), 'abcdefghijkl']) it('rejects invalid ObjectId ' + id, () => {
    let status; service.getCouponById(id).subscribe({ error: e => status = e.status }); expect(status).toBe(400); http.expectNone(r => r.url.startsWith(url));
  });
  it('does not accept wrong IDs or an unconfirmed mutation', () => {
    let status;
    service.getCouponById('c'.repeat(24)).subscribe({ error: e => status = e.status });
    http.expectOne(url + '/' + 'c'.repeat(24)).flush(one()); expect(status).toBe(502);
    service.updateCoupon(coupon.id, { value: 20 }).subscribe({ error: e => status = e.status });
    http.expectOne(url + '/' + coupon.id).flush(mutation()); expect(status).toBe(502);
  });
  it('blocks duplicate writes and releases ownership on completion', () => {
    service.createCoupon(body).subscribe(); let status;
    service.createCoupon(body).subscribe({ error: e => status = e.status }); expect(status).toBe(409);
    http.expectOne(url).flush(mutation());
    service.updateCoupon(coupon.id, { value: 20 }).subscribe(); http.expectOne(url + '/' + coupon.id).flush(mutation({ value: 20 }));
  });
  it('drops replies and errors from an old authentication generation', () => {
    let received = false;
    service.getCoupons().subscribe({ next: () => received = true, error: () => received = true });
    const old = http.expectOne(url); auth.logout(); login('ADMIN_ROLE', 'new');
    old.flush({ ok: true, coupons: [coupon], evaluatedAt: at }); expect(received).toBe(false); expect(auth.role()).toBe('ADMIN_ROLE');
  });
  it('requires an administrator for every operation', () => {
    auth.logout(); login('CLIENT_ROLE');
    for (const operation of [() => service.getCoupons(), () => service.getCouponById(coupon.id), () => service.createCoupon(body),
      () => service.updateCoupon(coupon.id, { active: false }), () => service.deactivateCoupon(coupon.id), () => service.reactivateCoupon(coupon.id)]) {
      let status; (operation() as Observable<unknown>).subscribe({ error: e => status = e.status }); expect(status).toBe(403);
    }
    http.expectNone(r => r.url.startsWith(url)); auth.logout();
    let status; service.getCoupons().subscribe({ error: e => status = e.status }); expect(status).toBe(401);
  });
});
