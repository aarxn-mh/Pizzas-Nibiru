import { inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, defaultIfEmpty, map, of, take, timeout } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const clientGuard: CanActivateFn = (route, state) => {
  const auth = inject(AuthService), router = inject(Router);
  const orders = route.data?.['clientDestination'] === 'orders';
  const login = () => router.createUrlTree(['/login'], { queryParams: { returnUrl: orders ? '/mis-pedidos' : '/checkout' } });
  const session = auth.authenticationSnapshot();
  if (!session) return login();
  const denied = (temporary = false) => {
    if (!auth.authenticationSnapshot()) return login();
    return temporary && auth.isCurrent(session.generation) && auth.role() === 'CLIENT_ROLE'
      ? router.createUrlTree(orders ? ['/mi-cuenta'] : ['/carrito'], { queryParams: orders ? { ordersUnavailable: '1' } : { checkoutUnavailable: '1' } }) : router.createUrlTree(['/home']);
  };
  return auth.getMe().pipe(
    timeout({ first: 10000 }), defaultIfEmpty(null),
    map(result => {
      if (!auth.isCurrent(session.generation) || auth.user()?.id !== session.user.id) return denied();
      if (!result) return denied(true);
      return result.user.role === 'CLIENT_ROLE' ? true : denied();
    }),
    catchError((error: unknown) => {
      const unauthorized = error instanceof HttpErrorResponse && error.status === 401;
      if (unauthorized) auth.invalidateIfCurrent(session.generation);
      return of(denied(!unauthorized));
    }), take(1),
  );
};
