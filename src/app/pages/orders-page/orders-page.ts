import localeEsMx from '@angular/common/locales/es-MX';
import { CurrencyPipe, registerLocaleData } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { catchError, EMPTY, finalize, Observable, Subject, switchMap, tap, timeout } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { OrderService } from '../../services/order.service';
import { ORDER_STATUSES, OrderDto, OrderFilters, OrderListResponse, OrderStatus } from '../../interfaces/order.interface';
import { formatCouponDate } from '../../validators/coupon.validators';

registerLocaleData(localeEsMx);
interface Owner { identity: string; generation: number; revision: number; filters?: OrderFilters; id?: string; }

@Component({
  standalone: true,
  imports: [RouterLink, CurrencyPipe],
  selector: 'app-orders-page',
  styleUrl: './orders-page.css',
  templateUrl: './orders-page.html',
})
export class OrdersPage {
  private readonly auth = inject(AuthService);
  private readonly orders = inject(OrderService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly bound = signal<{ identity: string; generation: number } | null>(null);
  private readonly listValue = signal<OrderListResponse | null>(null);
  private readonly detailValue = signal<OrderDto | null>(null);
  private readonly listPending = signal(false);
  private readonly detailPending = signal(false);
  private readonly listError = signal('');
  private readonly detailError = signal('');
  private readonly blockedValue = signal(false);
  private readonly statusValue = signal<OrderStatus | ''>('');
  private readonly pageValue = signal(1);
  private readonly selectedValue = signal<string | null>(null);
  private readonly lists = new Subject<Owner | null>();
  private readonly details = new Subject<Owner | null>();
  private activeList: Owner | null = null;
  private activeDetail: Owner | null = null;
  private revision = 0;
  private readonly privateVisible = computed(() => { const b = this.bound(); return !!b && this.auth.isCurrent(b.generation) && this.auth.user()?.id === b.identity && this.auth.role() === 'CLIENT_ROLE' && !this.blockedValue(); });
  readonly status = this.statusValue.asReadonly();
  readonly page = this.pageValue.asReadonly();
  readonly states = ORDER_STATUSES;
  readonly labels: Readonly<Record<OrderStatus, string>> = { PENDING: 'Pendiente', CONFIRMED: 'Confirmado', PREPARING: 'Preparando', READY: 'Listo', DELIVERED: 'Entregado', CANCELLED: 'Cancelado' };
  readonly list = computed(() => this.privateVisible() ? this.listValue() : null);
  readonly detail = computed(() => this.privateVisible() ? this.detailValue() : null);
  readonly selected = computed(() => this.privateVisible() ? this.selectedValue() : null);
  readonly loading = computed(() => this.privateVisible() && this.listPending());
  readonly loadingDetail = computed(() => this.privateVisible() && this.detailPending());
  readonly error = this.listError.asReadonly();
  readonly errorDetail = this.detailError.asReadonly();
  readonly blocked = this.blockedValue.asReadonly();
  readonly date = formatCouponDate;
  
  constructor() {
    this.lists.pipe(switchMap(owner => owner ? this.readList(owner) : EMPTY), takeUntilDestroyed()).subscribe();
    this.details.pipe(switchMap(owner => owner ? this.readDetail(owner) : EMPTY), takeUntilDestroyed()).subscribe();
    effect(() => { this.auth.user(); this.auth.authenticationGeneration(); untracked(() => this.synchronize()); });
    this.destroyRef.onDestroy(() => { this.activeList = null; this.activeDetail = null; this.lists.complete(); this.details.complete(); });
  }

  private synchronize(): void {
    const session = this.auth.authenticationSnapshot(), previous = this.bound();
    
    if (!session || session.user.role !== 'CLIENT_ROLE') {
      this.clear(); this.bound.set(null);
      if (!this.router.currentNavigation()) void this.router.navigate(session?.user.role === 'ADMIN_ROLE' || this.auth.sessionEnd()?.reason === 'logout' ? ['/home'] : ['/login'],
        { replaceUrl: true, ...(!session && this.auth.sessionEnd()?.reason !== 'logout' ? { queryParams: { returnUrl: '/mis-pedidos' } } : {}) });
      return;
    }
    
    if (previous?.identity !== session.user.id || previous.generation !== session.generation) {
      this.clear(); this.blockedValue.set(false); this.statusValue.set(''); this.pageValue.set(1);
      this.bound.set({ identity: session.user.id, generation: session.generation }); this.load();
    }
  }
  
  private clear(): void {
    this.activeList = null; this.activeDetail = null; this.lists.next(null); this.details.next(null);
    this.listValue.set(null); this.detailValue.set(null); this.selectedValue.set(null);
    this.listPending.set(false); this.detailPending.set(false); this.listError.set(''); this.detailError.set('');
  }
  
  private current(owner: Owner): boolean {
    return !this.destroyRef.destroyed && this.auth.isCurrent(owner.generation) && this.auth.user()?.id === owner.identity && this.auth.role() === 'CLIENT_ROLE' && !this.blockedValue();
  }
  
  private owner(): Owner | null { const b = this.bound(); return b && this.privateVisible() ? { ...b, revision: ++this.revision } : null; }
  changeStatus(value: string): void {
    if (value !== '' && !ORDER_STATUSES.includes(value as OrderStatus)) return;
    this.statusValue.set(value as OrderStatus | ''); this.refresh();
  }
  
  refresh(): void { this.pageValue.set(1); this.load(); }
  previous(): void { if (this.page() > 1 && !this.loading()) { this.pageValue.update(p => p - 1); this.load(); } }
  
  next(): void { if (this.list()?.pagination.hasNext && !this.loading()) { this.pageValue.update(p => p + 1); this.load(); } }
  private load(): void {
    const owner = this.owner(); if (!owner) return;
    this.closeDetail(false); this.activeList = owner; owner.filters = { page: this.page(), ...(this.status() ? { status: this.status() as OrderStatus } : {}) };
    this.listValue.set(null); this.listError.set(''); this.listPending.set(true); this.lists.next(owner);
  }
  
  private readList(owner: Owner): Observable<unknown> {
    return this.orders.getOrders(owner.filters).pipe(timeout({ first: 10000 }), tap(result => {
      if (this.activeList === owner && this.current(owner)) this.listValue.set(result);
    }), catchError(error => this.failed(error, owner, false)), finalize(() => {
      if (this.activeList === owner) { this.activeList = null; this.listPending.set(false); }
    }));
  }
  
  openDetail(id: string): void {
    const owner = this.owner(); if (!owner || !this.list()?.orders.some(o => o.id === id)) return;
    owner.id = id; this.activeDetail = owner; this.selectedValue.set(id); this.detailValue.set(null); this.detailError.set(''); this.detailPending.set(true); this.details.next(owner);
  }
  
  private readDetail(owner: Owner): Observable<unknown> {
    return this.orders.getOrderById(owner.id!).pipe(timeout({ first: 10000 }), tap(result => {
      if (this.activeDetail !== owner || !this.current(owner)) return;
      this.detailValue.set(result.order);
      afterNextRender(() => { if (this.current(owner) && this.selected() === owner.id) this.element.nativeElement.querySelector<HTMLElement>('#order-detail-title')?.focus(); }, { injector: this.injector });
    }), catchError(error => this.failed(error, owner, true)), finalize(() => {
      if (this.activeDetail === owner) { this.activeDetail = null; this.detailPending.set(false); }
    }));
  }
  
  closeDetail(focus = true): void {
    const id = this.selectedValue(); this.activeDetail = null; this.details.next(null); this.detailValue.set(null); this.selectedValue.set(null); this.detailError.set(''); this.detailPending.set(false);
    if (focus && id) this.element.nativeElement.querySelector<HTMLElement>('[data-order-id="' + id + '"]')?.focus();
  }
  
  private failed(error: unknown, owner: Owner, detail: boolean): Observable<never> {
    if (!this.current(owner) || (detail ? this.activeDetail : this.activeList) !== owner) return EMPTY;
    const status = error instanceof HttpErrorResponse ? error.status : 0;
    if (status === 401) { this.auth.invalidateIfCurrent(owner.generation); return EMPTY; }
    const messages: Record<number,string> = { 0: 'No se pudo comunicar con el servidor. Inténtalo nuevamente.', 400: 'La consulta no es válida.', 404: 'Pedido no encontrado. Actualiza el historial.',
      500: 'No se pudieron consultar los pedidos.', 502: 'El servidor devolvió datos de pedidos incorrectos.', 503: 'El servicio está temporalmente indisponible.' };
    (detail ? this.detailError : this.listError).set(messages[status] ?? 'No fue posible completar la consulta. Inténtalo nuevamente.');
    if (status === 403) {
      this.clear(); this.blockedValue.set(true); this.listError.set('No se autorizó la consulta. Comprobando los permisos de la sesión…');
      this.auth.getMe().pipe(timeout({ first: 10000 }), takeUntilDestroyed(this.destroyRef)).subscribe({
        next: result => {
          if (!this.auth.isCurrent(owner.generation) || this.auth.user()?.id !== owner.identity) return;
          if (result.user.role === 'CLIENT_ROLE') { this.blockedValue.set(false); this.listError.set('Permisos comprobados. Actualiza el historial para volver a consultar.'); }
          else void this.router.navigate(['/home'], { replaceUrl: true });
        }, error: failure => { if (failure instanceof HttpErrorResponse && failure.status === 401) this.auth.invalidateIfCurrent(owner.generation); else if (this.auth.isCurrent(owner.generation)) this.listError.set('No fue posible comprobar los permisos. Vuelve a Mi cuenta para verificar tu sesión.'); },
      });
    }
    return EMPTY;
  }
}
