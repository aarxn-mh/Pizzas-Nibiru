import { TestBed } from '@angular/core/testing';
import { HttpClient, HttpParams, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AuthService } from '../services/auth.service';
import { environment } from '../../environments/environment';
import { authInterceptor } from './auth.interceptor';

describe('authInterceptor', () => {
  let auth: AuthService, http: HttpTestingController, client: HttpClient;
  const api = environment.apiUrl;
  const user = { id: 'a', firstName: 'Ana', lastName: 'Demo', phone: '123', email: 'a@example.com', role: 'CLIENT_ROLE' };
  function login(token = 'a') {
    auth.login({ email: user.email, password: 'demo' }).subscribe();
    const req = http.expectOne(api + '/auth/login'); expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({ ok: true, token, expiresIn: 1800, user });
  }
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController); client = TestBed.inject(HttpClient); auth = TestBed.inject(AuthService);
  });
  afterEach(() => http.verify());
  it('autoriza GET de historial y detalle con parámetros estrictos', () => {
    login(); const orders = api + '/orders';
    for (const [method, target, allowed] of [['GET', orders, true],['GET', orders + '?status=PENDING&page=2', true],['GET', orders + '/' + 'a'.repeat(24), true],
      ['GET', orders + '?status=Pendiente', false],['GET', orders + '?page=0', false],['GET', orders + '?page=1e2', false],['GET', orders + '?page=9007199254740991', false],
      ['GET', orders + '?page=1&page=1', false],['GET', orders + '?page[]=1', false],['GET', orders + '?userId=x', false],['GET', orders + '/' + 'a'.repeat(24) + '?page=1', false],
      ['GET', orders + '/bad', false],['PATCH', orders + '/' + 'a'.repeat(24), false],['DELETE', orders, false],['GET', api + '/x/../orders', false],['GET', 'https://evil.example/api/orders', false]] as const) {
      client.request(method, target).subscribe(); const request = http.expectOne(target); expect(request.request.headers.has('Authorization')).toBe(allowed); request.flush({});
    }
  });
  it('autoriza solo POST orders exacto, mismo origen y sin consulta', () => {
    login(); const url = api + '/orders';
    for (const [method, target, allowed] of [['POST', url, true], ['GET', url, true], ['PATCH', url, false], ['DELETE', url, false],
      ['POST', url + '/', false], ['POST', url + '/abc', false], ['POST', url + '?x=1', false], ['POST', url + '#x', false],
      ['POST', api + '/x/../orders', false], ['POST', api + '/%6Frders', false], ['POST', 'https://evil.example/api/orders', false]] as const) {
      client.request(method, target).subscribe(); const request = http.expectOne(target);
      expect(request.request.headers.has('Authorization')).toBe(allowed); request.flush({});
    }
  });
  
  it('authenticates only the exact administrative methods and valid ObjectId routes', () => {
    login(); const list = api + '/admin/categories', item = list + '/' + 'a'.repeat(24);
    for (const [method, url] of [['GET', list], ['POST', list], ['GET', item], ['PATCH', item], ['DELETE', item]]) {
      client.request(method!, url!).subscribe(); const request = http.expectOne(url!);
      expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
    }
    for (const active of ['true', 'false']) {
      client.get(list, { params: new HttpParams().set('active', active) }).subscribe();
      const request = http.expectOne(list + '?active=' + active); expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
    }
  });

  it('rejects manipulated category paths, queries, methods and public destinations', () => {
    login(); const list = api + '/admin/categories', item = list + '/' + 'a'.repeat(24);
    for (const url of [api + '/categories', api + '/categories/' + 'a'.repeat(24), list + '-fake', list + '/',
      list + '/pizza', list + '/' + 'g'.repeat(24), item + '/extra', item + '?active=true', item + '#x',
      list + '?active=true&active=false', list + '?active=true&active=true', list + '?search=x', list + '?active[]=true',
      list + '?active=TRUE', list + '?active=', api + '/admin/x/../categories', api + '/admin/%63ategories',
      list + '/%61' + 'a'.repeat(23), 'https://evil.example/api/admin/categories', 'http://localhost.evil.example/api/admin/categories']) {
      client.get(url).subscribe(); const request = http.expectOne(url); expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
    for (const [method, url] of [['PUT', list], ['DELETE', list], ['PATCH', list], ['POST', item], ['POST', list + '?active=true']]) {
      client.request(method!, url!).subscribe(); const request = http.expectOne(url!); expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
    client.get(list, { params: new HttpParams().set('active', 'true').append('active', 'false') }).subscribe();
    const request = http.expectOne(list + '?active=true&active=false'); expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
  });

  it('administrative 403 preserves the session; only current administrative 401 invalidates it', () => {
    login(); const url = api + '/admin/categories';
    client.get(url).subscribe({ error: () => {} }); http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' }); expect(auth.user()).not.toBeNull();
    client.get(url).subscribe({ error: () => {} }); const old = http.expectOne(url); login('replacement');
    old.flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.authenticationSnapshot()!.token).toBe('replacement');
    client.get(url).subscribe({ error: () => {} }); http.expectOne(url).flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.user()).toBeNull();
  });
  
  it('handles the first request without circular injection and authenticates /me', () => {
    login(); auth.getMe().subscribe(); const req = http.expectOne(api + '/auth/me');
    expect(req.request.headers.get('Authorization')).toBe('Bearer a'); req.flush({ ok: true, user });
  });
  it('can resolve AuthService for the first request initiated directly through HttpClient', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()] });
    client = TestBed.inject(HttpClient); http = TestBed.inject(HttpTestingController);
    client.get(api + '/auth/me').subscribe({ error: () => {} });
    const request = http.expectOne(api + '/auth/me');
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(TestBed.inject(AuthService).user()).toBeNull();
  });
  it('does not attach to public endpoints, similar hosts, deceptive paths or different methods', () => {
    login();
    for (const url of [api + '/auth/register', api + '/auth/login', api + '/health', api + '/auth/me-extra',
      api + '/other', api + '/auth/me/extra', 'https://evil.example/api/auth/me',
      'http://localhost.evil.example/api/auth/me', 'http://localhost:3000.evil.example/api/auth/me', '//evil.example/api/auth/me']) {
      client.get(url).subscribe(); const req = http.expectOne(url);
      expect(req.request.headers.has('Authorization')).toBe(false); req.flush({});
    }
    client.post(api + '/auth/me', {}).subscribe(); const req = http.expectOne(api + '/auth/me');
    expect(req.request.headers.has('Authorization')).toBe(false); req.flush({});
  });
  it('resolves relative configuration and preserves explicit authorization', () => {
    login(); const base = new URL(api, document.baseURI); const url = base.origin + base.pathname + '/auth/me';
    client.get(url).subscribe(); const req = http.expectOne(url);
    expect(req.request.headers.get('Authorization')).toBe('Bearer a'); req.flush({});
    client.get(url, { headers: { Authorization: 'Custom explicit' } }).subscribe();
    const explicit = http.expectOne(url); expect(explicit.request.headers.get('Authorization')).toBe('Custom explicit'); explicit.flush({});
  });
  it('clears only the matching generation for protected 401', () => {
    login(); auth.getMe().subscribe({ error: () => {} });
    http.expectOne(api + '/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.user()).toBeNull();
    login(); auth.getMe().subscribe({ error: () => {} }); const old = http.expectOne(api + '/auth/me');
    login('new'); old.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(auth.authenticationSnapshot()?.token).toBe('new');
  });
  it('preserves the session for Login 401 and protected 400, 403, 429, 500 and 503', () => {
    login(); auth.login({ email: user.email, password: 'wrong' }).subscribe({ error: () => {} });
    http.expectOne(api + '/auth/login').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(auth.isAuthenticated()).toBe(true);
    for (const status of [400, 403, 429, 500, 503]) {
      auth.getMe().subscribe({ error: () => {} }); http.expectOne(api + '/auth/me').flush({}, { status, statusText: 'Error' });
      expect(auth.isAuthenticated()).toBe(true);
    }
  });

  it('attaches JWT to PATCH only on the exact allowed origin and path', () => {
    login();
    client.patch(api + '/auth/me', { phone: '1' }).subscribe();
    const request = http.expectOne(api + '/auth/me');
    expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
    for (const url of [api + '/auth/login', api + '/auth/register', api + '/health', api + '/auth/me-extra',
      api + '/auth/me/extra', 'https://evil.example/api/auth/me', 'http://localhost.evil.example/api/auth/me']) {
      client.patch(url, {}).subscribe();
      const req = http.expectOne(url); expect(req.request.headers.has('Authorization')).toBe(false); req.flush({});
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      client.request(method, api + '/auth/me').subscribe();
      const req = http.expectOne(api + '/auth/me'); expect(req.request.headers.has('Authorization')).toBe(false); req.flush({});
    }
  });
  it('handles matching PATCH 401 but ignores old 401 and temporary PATCH failures', () => {
    login(); auth.updateMe({ phone: '1' }).subscribe();
    http.expectOne(api + '/auth/me').flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(auth.user()).toBeNull();
    login(); auth.updateMe({ phone: '1' }).subscribe();
    const old = http.expectOne(api + '/auth/me');
    login('new'); old.flush({}, { status: 401, statusText: 'Unauthorized' });
    expect(auth.authenticationSnapshot()!.token).toBe('new');
    for (const status of [400, 413, 429, 500, 503, 0]) {
      auth.updateMe({ phone: '1' }).subscribe({ error: () => {} });
      const req = http.expectOne(api + '/auth/me');
      if (status === 0) req.error(new ProgressEvent('error'));
      else req.flush({}, { status, statusText: 'Error' });
      expect(auth.authenticationSnapshot()!.token).toBe('new');
    }
  });

  for (const suffix of ['/email', '/password']) {
    it('protects only PATCH at ' + suffix + ' and preserves auth on 403', () => {
      login();
      client.patch(api + '/auth/me' + suffix, {}).subscribe({ error: () => {} });
      const req = http.expectOne(api + '/auth/me' + suffix);
      expect(req.request.headers.get('Authorization')).toBe('Bearer a');
      req.flush({}, { status: 403, statusText: 'Forbidden' }); expect(auth.user()).not.toBeNull();
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        client.request(method, api + '/auth/me' + suffix).subscribe();
        const publicRequest = http.expectOne(api + '/auth/me' + suffix);
        expect(publicRequest.request.headers.has('Authorization')).toBe(false); publicRequest.flush({});
      }
      for (const url of [api + '/auth/me' + suffix + '/extra', api + '/auth/me' + suffix + '-fake',
        'https://evil.example/api/auth/me' + suffix, 'http://localhost.evil.example/api/auth/me' + suffix]) {
        client.patch(url, {}).subscribe();
        const other = http.expectOne(url); expect(other.request.headers.has('Authorization')).toBe(false); other.flush({});
      }
    });
    it('a current 401 ends its session while an old ' + suffix + ' 401 cannot end a newer one', () => {
      login(); client.patch(api + '/auth/me' + suffix, {}).subscribe({ error: () => {} });
      http.expectOne(api + '/auth/me' + suffix).flush({}, { status: 401, statusText: 'Unauthorized' });
      expect(auth.sessionEnd()!.reason).toBe('unauthorized');
      login(); client.patch(api + '/auth/me' + suffix, {}).subscribe({ error: () => {} });
      const old = http.expectOne(api + '/auth/me' + suffix); login('new');
      old.flush({}, { status: 401, statusText: 'Unauthorized' });
      expect(auth.authenticationSnapshot()!.token).toBe('new');
    });
  }
  for (const [method, suffix] of [['GET', ''], ['POST', ''], ['GET', '?active=false&available=false&category=' + 'a'.repeat(24)], ['GET', '/' + 'A'.repeat(24)], ['PATCH', '/' + 'a'.repeat(24)], ['DELETE', '/' + 'a'.repeat(24)]]) it('attaches JWT only to approved product operation ' + method + suffix, () => {
    login(); const url = api + '/admin/products' + suffix; client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
  });
  for (const [method, suffix] of [['PUT', ''], ['PATCH', ''], ['DELETE', ''], ['POST', '?active=true'], ['GET', '?active=false&active=true'], ['GET', '?category=' + 'a'.repeat(24) + '&category=' + 'b'.repeat(24)], ['GET', '?available=0'], ['GET', '?category=pizza'], ['GET', '?featured=true'], ['GET', '?active[]=true'], ['GET', '/' + 'a'.repeat(24) + '?active=true'], ['POST', '/' + 'a'.repeat(24)], ['GET', '/pizza'], ['GET', '/../categories'], ['GET', '/%2e%2e/categories'], ['GET', '-fake'], ['GET', '#fragment']]) it('does not authorize manipulated product operation ' + method + suffix, () => {
    login(); const url = api + '/admin/products' + suffix; client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
  });
  it('keeps public product queries and other origins unauthenticated', () => {
    login(); for (const url of [api + '/products', api + '/products/' + 'a'.repeat(24), 'https://evil.example/api/admin/products', 'http://localhost.evil.example/api/admin/products']) {
      client.get(url).subscribe(); const request = http.expectOne(url); expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
  });
  it('handles product 401 by generation and never logs out for 403', () => {
    login(); client.get(api + '/admin/products').subscribe({ error: () => {} }); http.expectOne(api + '/admin/products').flush({}, { status: 403, statusText: 'Forbidden' }); expect(auth.user()).not.toBeNull();
    client.get(api + '/admin/products').subscribe({ error: () => {} }); const old = http.expectOne(api + '/admin/products'); login('new'); old.flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.authenticationSnapshot()!.token).toBe('new');
    client.get(api + '/admin/products').subscribe({ error: () => {} }); http.expectOne(api + '/admin/products').flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.user()).toBeNull();
  });


  for (const [method, suffix] of [['GET', ''], ['GET', '?q=ana&role=CLIENT_ROLE&active=false'], ['GET', '?q=' + encodeURIComponent('🔭'.repeat(100))], ['GET', '/' + 'a'.repeat(24)], ['PATCH', '/' + 'a'.repeat(24)], ['DELETE', '/' + 'a'.repeat(24)]]) it('authenticates only allowed users operation ' + method + suffix, () => {
    login(); const url = api + '/admin/users' + suffix; client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
  });
  for (const [method, suffix] of [['POST', ''], ['PATCH', ''], ['PUT', '/' + 'a'.repeat(24)], ['GET', '/123'], ['GET', '?q='], ['GET', '?q=%20'], ['GET', '?q=' + encodeURIComponent('🔭'.repeat(101))], ['GET', '?q=a&q=a'], ['GET', '?active=true&active=false'], ['GET', '?role=ADMIN'], ['GET', '?active=0'], ['GET', '?q[]=ana'], ['GET', '?q[$ne]=x'], ['GET', '?unknown=1'], ['GET', '/' + 'a'.repeat(24) + '?active=true'], ['DELETE', '/' + 'a'.repeat(24) + '?q=ana'], ['GET', '/%61' + 'a'.repeat(23)], ['GET', '/./' + 'a'.repeat(24)]]) it('does not authorize manipulated users request ' + method + suffix, () => {
    login(); const url = api + '/admin/users' + suffix; client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
  });
  it('keeps users authorization scoped to the exact origin and ignores old 401 generations', () => {
    login(); for (const url of ['https://evil.example/api/admin/users', api + '/admin/users#x', api + '/admin/x/../users']) {
      client.get(url).subscribe(); const request = http.expectOne(url); expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
    client.get(api + '/admin/users').subscribe({ error: () => {} }); const old = http.expectOne(api + '/admin/users'); login('nuevo'); old.flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.isAuthenticated()).toBe(true);
    client.get(api + '/admin/users').subscribe({ error: () => {} }); http.expectOne(api + '/admin/users').flush({}, { status: 403, statusText: 'Forbidden' }); expect(auth.isAuthenticated()).toBe(true);
  });

  for (const [method, suffix] of [
    ['GET', ''], ['GET', '?q=nibiru&discountType=PERCENTAGE&active=false&status=INACTIVE'],
    ['POST', ''], ...['GET', 'PATCH', 'DELETE'].map(method => [method, '/' + 'b'.repeat(24)]),
  ]) it('authorizes exact coupon operation ' + method + suffix, () => {
    login(); const url = api + '/admin/coupons' + suffix;
    client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.get('Authorization')).toBe('Bearer a'); request.flush({});
  });
  for (const [method, suffix] of [
    ['PUT', ''], ['POST', '?active=true'], ['GET', '?active=1'], ['GET', '?active=false&active=false'],
    ['GET', '?q='], ['GET', '?q=' + encodeURIComponent('🔭'.repeat(101))], ['GET', '?q[]=a'],
    ['GET', '?status=current'], ['GET', '?discountType=percent'], ['GET', '?unknown=x'],
    ['GET', '/bad'], ['GET', '/' + 'b'.repeat(24) + '?active=true'], ['POST', '/' + 'b'.repeat(24)],
    ['GET', '/'], ['GET', '#fragment'],
  ]) it('does not attach JWT to invalid coupon operation ' + method + suffix, () => {
    login(); const url = api + '/admin/coupons' + suffix;
    client.request(method!, url).subscribe(); const request = http.expectOne(url);
    expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
  });
  it('keeps coupon credentials within the exact origin and written path', () => {
    login();
    for (const url of ['https://evil.example/api/admin/coupons', api + '/admin/x/../coupons', api + '/admin/%63oupons']) {
      client.get(url).subscribe(); const request = http.expectOne(url);
      expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
  });
  it('autoriza únicamente POST quote del origen exacto sin parámetros', () => {
    login(); const url = api + '/checkout/quote'; client.post(url, {}).subscribe();
    const allowed = http.expectOne(url); expect(allowed.request.headers.get('Authorization')).toBe('Bearer a'); allowed.flush({});
    for (const [method, target] of [['GET', url], ['PUT', url], ['PATCH', url], ['POST', url + '/'], ['POST', url + '?x=1'],
      ['POST', api + '/checkout/orders'], ['POST', api + '/checkout/%71uote'], ['POST', api + '/checkout/x/../quote'],
      ['POST', 'https://evil.example/api/checkout/quote'], ['POST', url + '#x']]) {
      client.request(method!, target!, { body: {} }).subscribe(); const request = http.expectOne(target!);
      expect(request.request.headers.has('Authorization')).toBe(false); request.flush({});
    }
  });
  it('403 de Checkout no cierra la sesión y un 401 antiguo no invalida otra cuenta', () => {
    login(); const url = api + '/checkout/quote'; client.post(url, {}).subscribe({ error: () => {} });
    http.expectOne(url).flush({}, { status: 403, statusText: 'Forbidden' }); expect(auth.isAuthenticated()).toBe(true);
    client.post(url, {}).subscribe({ error: () => {} }); const old = http.expectOne(url); login('new');
    old.flush({}, { status: 401, statusText: 'Unauthorized' }); expect(auth.authenticationSnapshot()!.token).toBe('new');
  });
});
