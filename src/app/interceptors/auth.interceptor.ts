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
    const destination = new URL(req.urlWithParams, document.baseURI);
    
    const me = `${api.pathname.replace(/\/$/, '')}/auth/me`;
    const categories = `${api.pathname.replace(/\/$/, '')}/admin/categories`;
    const query = [...destination.searchParams.entries()];
    const listQuery = query.length === 0 || (query.length === 1 && query[0]![0] === 'active' && ['true', 'false'].includes(query[0]![1]));
    
    const adminList = destination.pathname === categories &&
      ((req.method === 'GET' && listQuery) || (req.method === 'POST' && query.length === 0));
    
    const suffix = destination.pathname.slice(categories.length + 1);
    
    const adminItem = destination.pathname.startsWith(categories + '/') && /^[a-f\d]{24}$/i.test(suffix) &&
      ['GET', 'PATCH', 'DELETE'].includes(req.method) && query.length === 0;
    
    const products = `${api.pathname.replace(/\/$/, '')}/admin/products`;
    
    const productQuery = new Set(query.map(([key]) => key)).size === query.length && query.every(([key, value]) =>
      key === 'category' ? /^[a-f\d]{24}$/i.test(value) : ['active', 'available'].includes(key) && ['true', 'false'].includes(value));
    
    const productList = destination.pathname === products &&
      ((req.method === 'GET' && productQuery) || (req.method === 'POST' && query.length === 0));
    
    const productSuffix = destination.pathname.slice(products.length + 1);
    
    const productItem = destination.pathname.startsWith(products + '/') && /^[a-f\d]{24}$/i.test(productSuffix) &&
      ['GET', 'PATCH', 'DELETE'].includes(req.method) && query.length === 0;

    const users = `${api.pathname.replace(/\/$/, '')}/admin/users`;
    const userQuery = new Set(query.map(([key]) => key)).size === query.length && query.every(([key, value]) => {
      if (key === 'q') return [...value.trim()].length >= 1 && [...value.trim()].length <= 100;
      if (key === 'role') return ['CLIENT_ROLE', 'ADMIN_ROLE'].includes(value);
      return key === 'active' && ['true', 'false'].includes(value);
    });
    const userList = destination.pathname === users && req.method === 'GET' && userQuery;
    const userSuffix = destination.pathname.slice(users.length + 1);
    const userItem = destination.pathname.startsWith(users + '/') && /^[a-f\d]{24}$/i.test(userSuffix) &&
      ['GET', 'PATCH', 'DELETE'].includes(req.method) && query.length === 0;

    const coupons = `${api.pathname.replace(/\/$/, '')}/admin/coupons`;
    const couponQuery = new Set(query.map(([key]) => key)).size === query.length && query.every(([key, value]) => {
      if (key === 'q') return [...value.trim()].length >= 1 && [...value.trim()].length <= 100;
      if (key === 'discountType') return ['PERCENTAGE', 'FIXED_AMOUNT'].includes(value);
      if (key === 'status') return ['INACTIVE', 'SCHEDULED', 'EXPIRED', 'CURRENT'].includes(value);
      return key === 'active' && ['true', 'false'].includes(value);
    });
    
    const couponList = destination.pathname === coupons &&
      ((req.method === 'GET' && couponQuery) || (req.method === 'POST' && query.length === 0));
    const couponSuffix = destination.pathname.slice(coupons.length + 1);
    const couponItem = destination.pathname.startsWith(coupons + '/') && /^[a-f\d]{24}$/i.test(couponSuffix) &&
      ['GET', 'PATCH', 'DELETE'].includes(req.method) && query.length === 0;
    
      // Comparar también la ruta escrita evita que URL normalice segmentos .. antes de autorizar.
    const writtenPath = req.url.split(/[?#]/, 1)[0]!.replace(/^[a-z][a-z\d+.-]*:\/\/[^/]+/i, '');
    
    const unmodifiedPath = !writtenPath.includes('\\') && !/%|(?:^|\/)\.{1,2}(?:\/|$)/.test(writtenPath);
    
    const protectedOperation = (destination.pathname === me && ['GET', 'PATCH'].includes(req.method)) ||
      (req.method === 'PATCH' && [me + '/email', me + '/password'].includes(destination.pathname));
    const checkoutQuote = req.method === 'POST' && query.length === 0 && destination.pathname === `${api.pathname.replace(/\/$/, '')}/checkout/quote`;
    const createOrder = req.method === 'POST' && query.length === 0 && destination.pathname === `${api.pathname.replace(/\/$/, '')}/orders`;
    
    const orders = `${api.pathname.replace(/\/$/, '')}/orders`;
    const orderQuery = new Set(query.map(([key]) => key)).size === query.length && query.every(([key, value]) => {
      if (key === 'status') return ['PENDING','CONFIRMED','PREPARING','READY','DELIVERED','CANCELLED'].includes(value);
      const page = Number(value);
      return key === 'page' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(page) && Number.isSafeInteger((page - 1) * 20);
    });
    
    const readOrder = req.method === 'GET' && ((destination.pathname === orders && orderQuery) ||
      (destination.pathname.startsWith(orders + '/') && /^[a-f\d]{24}$/i.test(destination.pathname.slice(orders.length + 1)) && query.length === 0));
    allowed = ['http:', 'https:'].includes(destination.protocol) && !destination.username && !destination.password &&
      destination.origin === api.origin && !destination.hash && unmodifiedPath && (protectedOperation || checkoutQuote || createOrder || readOrder || adminList || adminItem || productList || productItem || userList || userItem || couponList || couponItem);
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
