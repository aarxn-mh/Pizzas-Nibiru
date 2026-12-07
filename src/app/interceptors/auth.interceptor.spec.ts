import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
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
});
