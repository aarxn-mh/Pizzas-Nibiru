import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, provideRouter, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { authGuard } from './auth-guard';
import { AuthService } from '../services/auth.service';
import { environment } from '../../environments/environment';

describe('authGuard', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [
    provideRouter([]), provideHttpClient(), provideHttpClientTesting(),
  ] }));
  afterEach(() => { TestBed.inject(HttpTestingController).verify(); vi.useRealTimers(); });
  const run = () => TestBed.runInInjectionContext(() =>
    authGuard({} as ActivatedRouteSnapshot, { url: '/mi-cuenta' } as RouterStateSnapshot));
  function login() {
    TestBed.inject(AuthService).login({ email: 'a@example.com', password: 'demo' }).subscribe();
    TestBed.inject(HttpTestingController).expectOne(environment.apiUrl + '/auth/login').flush({
      ok: true, token: 'demo', expiresIn: 1800,
      user: { id: 'a', firstName: 'Ana', lastName: 'Demo', email: 'a@example.com', phone: '123', role: 'CLIENT_ROLE' },
    });
  }
  it('returns a Login UrlTree with the only allowed internal return for a visitor', () => {
    const result = run();
    expect(result).toBeInstanceOf(UrlTree);
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe('/login?returnUrl=%2Fmi-cuenta');
  });
  it('allows a current session', () => { login(); expect(run()).toBe(true); });
  it('checks actual expiry even before the timer executes', () => {
    vi.useFakeTimers(); login();
    vi.setSystemTime(Date.now() + 1800001);
    expect(run()).toBeInstanceOf(UrlTree);
    expect(TestBed.inject(AuthService).user()).toBeNull();
  });
});
