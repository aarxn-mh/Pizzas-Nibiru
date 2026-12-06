import { DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { defer, EMPTY, map, mergeMap, Observable, of, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthUser, LoginRequest, LoginResponse, MeResponse, RegisterRequest, RegisterResponse } from '../interfaces/auth.interface';
import { CartService } from './cart';

interface Session {
  readonly token: string;
  readonly user: AuthUser;
  readonly expiresAt: number;
  readonly generation: number;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponse(): HttpErrorResponse {
  return new HttpErrorResponse({ status: 502, statusText: 'Respuesta de autenticación no válida' });
}

function publicUser(value: unknown): AuthUser {
  if (!object(value) || !['id', 'firstName', 'lastName', 'email', 'phone'].every(key => typeof value[key] === 'string' && value[key] !== '') ||
      (value['role'] !== 'CLIENT_ROLE' && value['role'] !== 'ADMIN_ROLE')) throw invalidResponse();
  
      // Proyectar campos públicos
  return Object.freeze({ id: value['id'] as string, firstName: value['firstName'] as string,
    lastName: value['lastName'] as string, email: value['email'] as string, phone: value['phone'] as string,
    role: value['role'] as AuthUser['role'] });
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly cart = inject(CartService);
  private readonly document = inject(DOCUMENT);
  private readonly sessionState = signal<Session | null>(null);
  private readonly noticeState = signal('');
  readonly notice = this.noticeState.asReadonly();
  private readonly session = this.sessionState.asReadonly();
  private generation = 0;
  private loginAttempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  readonly user = computed(() => this.session()?.user ?? null);
  readonly isAuthenticated = computed(() => this.session() !== null);
  readonly role = computed(() => this.user()?.role ?? null);

  constructor() {
    const check = () => this.expireIfNeeded();
    const window = this.document.defaultView;

    window?.addEventListener('focus', check);
    this.document.addEventListener('visibilitychange', check);
    
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      ++this.loginAttempt;
      ++this.generation;
      window?.removeEventListener('focus', check);
      this.document.removeEventListener('visibilitychange', check);
    });
  }

  register(input: RegisterRequest): Observable<RegisterResponse> {
    const body: RegisterRequest = { firstName: input.firstName.trim(), lastName: input.lastName.trim(),
      email: input.email.trim().toLowerCase(), phone: input.phone.trim(), password: input.password, confirmPassword: input.confirmPassword };
    return this.http.post<unknown>(`${environment.apiUrl}/auth/register`, body).pipe(map(value => {
      if (!object(value) || value['ok'] !== true || typeof value['msg'] !== 'string') throw invalidResponse();
      return { ok: true, msg: value['msg'] };
    }));
  }

  login(input: LoginRequest): Observable<LoginResponse> {
    return defer(() => {
      this.expireIfNeeded();
      const attempt = ++this.loginAttempt;
      const generation = this.generation;
      const startedAt = Date.now();
      
      return this.http.post<unknown>(`${environment.apiUrl}/auth/login`, {
        email: input.email.trim().toLowerCase(), password: input.password,
      }).pipe(mergeMap(value => {
        
        if (attempt !== this.loginAttempt || generation !== this.generation) return EMPTY;
        
        if (!object(value) || value['ok'] !== true || typeof value['token'] !== 'string' || !value['token'] || /\s/.test(value['token']) ||
            typeof value['expiresIn'] !== 'number' || !Number.isSafeInteger(value['expiresIn']) || value['expiresIn'] < 1 || value['expiresIn'] > 1800) throw invalidResponse();
        
        const user = publicUser(value['user']);
        const expiresAt = startedAt + value['expiresIn'] * 1000;
        
        if (expiresAt <= Date.now()) throw invalidResponse();
        
        const previous = this.session();
        if (!previous || previous.user.id !== user.id) this.cart.clear();
        
        const session: Session = Object.freeze({ token: value['token'], user, expiresAt, generation: ++this.generation });
        this.sessionState.set(session);
        this.noticeState.set('');
        this.schedule(session);
        
        return of({ ok: true as const, token: session.token, expiresIn: value['expiresIn'], user });
      }));
    });
  }

  getMe(): Observable<MeResponse> {
    return defer(() => {
      const snapshot = this.authenticationSnapshot();
      
      if (!snapshot) return throwError(() => new HttpErrorResponse({ status: 401 }));
      
      return this.http.get<unknown>(`${environment.apiUrl}/auth/me`).pipe(mergeMap(value => {
        if (!this.isCurrent(snapshot.generation)) return EMPTY;
        
        if (!object(value) || value['ok'] !== true) throw invalidResponse();
        
        const user = publicUser(value['user']);
        
        if (user.id !== snapshot.user.id) throw invalidResponse();
        this.sessionState.set(Object.freeze({ ...snapshot, user }));
        this.noticeState.set('');
        return of({ ok: true as const, user });
      }));
    });
  }

  authenticationSnapshot(): Session | null {
    this.expireIfNeeded();
    return this.session();
  }

  isCurrent(generation: number): boolean {
    return this.authenticationSnapshot()?.generation === generation;
  }

  invalidateIfCurrent(generation: number): void {
    if (this.session()?.generation === generation) this.logout();
  }

  reportProfileUnavailable(generation: number): void {
    if (this.isCurrent(generation)) this.noticeState.set('Sesión iniciada. No se pudo actualizar la información del usuario. Inténtalo más tarde.');
  }

  logout(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    ++this.loginAttempt;
    ++this.generation;
    if (this.session()) this.cart.clear();
    this.sessionState.set(null);
    this.noticeState.set('');
  }

  private expireIfNeeded(): void {
    const current = this.session();
    if (current && Date.now() >= current.expiresAt) this.logout();
  }

  private schedule(session: Session): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.session()?.generation !== session.generation) return;
      if (Date.now() >= session.expiresAt) this.logout();
      else this.schedule(session);
    }, Math.min(Math.max(0, session.expiresAt - Date.now()), 2147483647));
  }
}

export function authErrorMessage(error: unknown): string {
  if (!(error instanceof HttpErrorResponse)) return 'No se pudo completar la operación. Inténtalo más tarde.';
  switch (error.status) {
    case 0: return 'No se pudo comunicar con el servidor. Revisa la conexión y la disponibilidad del servicio.';
    case 400: return 'Revisa los datos enviados. La solicitud no es válida.';
    case 401: return 'Correo o contraseña incorrectos.';
    case 409: return 'El correo electrónico ya está registrado.';
    case 413: return 'La solicitud es demasiado grande.';
    case 429: {
      const retry = error.headers.get('Retry-After');
      const seconds = retry === null ? NaN : (/^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry) - Date.now()) / 1000));
      return Number.isFinite(seconds) && seconds > 0
        ? `Demasiados intentos. Vuelve a intentarlo en ${seconds} segundos.`
        : 'Demasiados intentos. Inténtalo más tarde.';
    }
    
    case 503: return 'El servicio está temporalmente no disponible. Inténtalo más tarde.';
    case 502: return 'El servidor devolvió una respuesta no válida.';
    default: return 'No se pudo completar la operación. Inténtalo más tarde.';
  }
}
