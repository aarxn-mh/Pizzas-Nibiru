import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from '../services/auth.service';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const document = inject(DOCUMENT);

  let allowed = false;

  try {
    const api = new URL(environment.apiUrl, document.baseURI);
    const destination = new URL(req.url, document.baseURI);
    
    const me = `${api.pathname.replace(/\/$/, '')}/auth/me`;
    const protectedOperation = (destination.pathname === me && ['GET', 'PATCH'].includes(req.method)) ||
      (req.method === 'PATCH' && [me + '/email', me + '/password'].includes(destination.pathname));
    allowed = ['http:', 'https:'].includes(destination.protocol) && !destination.username && !destination.password &&
      destination.origin === api.origin && protectedOperation;
  } catch { /* Una URL ajena o inválida no recibe nuestras credenciales. */ }
  
  if (!allowed || req.headers.has('Authorization')) return next(req);
  
  const auth = inject(AuthService);
  const snapshot = auth.authenticationSnapshot();
  
  if (!snapshot) return next(req);
  
  return next(req.clone({ setHeaders: { Authorization: `Bearer ${snapshot.token}` } })).pipe(catchError((error: unknown) => {
    if (error instanceof HttpErrorResponse && error.status === 401) auth.invalidateIfCurrent(snapshot.generation);
    return throwError(() => error);
  }));
};
