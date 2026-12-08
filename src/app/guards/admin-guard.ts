import { inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, defaultIfEmpty, map, of, take, timeout } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const adminGuard: CanActivateFn = (route, state) => {
  const auth = inject(AuthService), router = inject(Router);
  const destination = ['/admin/categorias', '/admin/productos', '/admin/usuarios', '/admin/cupones'].includes(state.url) ? state.url : '/admin/categorias';
  const login = () => router.createUrlTree(['/login'], { queryParams: { returnUrl: destination } });
  const snapshot = auth.authenticationSnapshot();
  
  if (!snapshot) return login();
  const denied = (unavailable: boolean) => {
    if (unavailable) auth.reportAdminUnavailable(snapshot.generation);
    return auth.authenticationSnapshot() ? router.createUrlTree(['/home']) : login();
  };
  
  return auth.getMe().pipe(
    timeout({ first: 10000 }),
    defaultIfEmpty(null),
    map(result => {
      if (!auth.isCurrent(snapshot.generation) || auth.user()?.id !== snapshot.user.id) return denied(false);
      if (!result) return denied(true);
      return result.user.role === 'ADMIN_ROLE' ? true : denied(false);
    }),
    catchError((error: unknown) => {
      const unauthorized = error instanceof HttpErrorResponse && error.status === 401;
      if (unauthorized) auth.invalidateIfCurrent(snapshot.generation);
      return of(denied(!unauthorized));
    }),
    take(1),
  );
};
