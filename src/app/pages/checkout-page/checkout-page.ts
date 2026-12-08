import localeEsMx from '@angular/common/locales/es-MX';
import { CurrencyPipe, DatePipe, registerLocaleData } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { catchError, defaultIfEmpty, EMPTY, finalize, map, Observable, of, Subject, switchMap, tap, timeout } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { CartService } from '../../services/cart';
import { CheckoutService, normalizeCheckoutRequest } from '../../services/checkout.service';
import { CheckoutErrorResponse, CheckoutIssue, CheckoutQuoteRequest, CheckoutQuoteResponse } from '../../interfaces/checkout.interface';
import { normalizeCouponCode, formatCouponDate } from '../../validators/coupon.validators';
import { trimmedRequired } from '../../validators/auth.validators';
import { OrderService } from '../../services/order.service';
import { AcceptedQuote } from '../../interfaces/order.interface';

registerLocaleData(localeEsMx);
type Phase = 'initial' | 'loading' | 'ready' | 'updating' | 'stale' | 'error' | 'issues' | 'session-lost';
interface ViewState { phase: Phase; response: CheckoutQuoteResponse | null; context: string | null; message: string; issues: readonly CheckoutIssue[]; priceChanged: boolean; }
interface Operation {
  revision: number; identity: string; generation: number; itemsKey: string; draft: string; catalogKey: string;
  body: CheckoutQuoteRequest; refreshCatalog: boolean;
}
const blank = (phase: Phase, message = ''): ViewState => ({ phase, message, response: null, context: null, issues: [], priceChanged: false });

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, CurrencyPipe, DatePipe],
  selector: 'app-checkout-page',
  styleUrl: './checkout-page.css',
  templateUrl: './checkout-page.html',
})
export class CheckoutPage {
  readonly auth = inject(AuthService);
  readonly cart = inject(CartService);
  private readonly checkout = inject(CheckoutService);
  readonly orders = inject(OrderService);
  readonly receipt = computed(() => this.orders.attempt()?.response?.order ?? null);
  readonly canConfirm = computed(() => this.canConfirmLater() && !this.orders.blocked());
  private handledOrder: object | null = null;
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly stateValue = signal<ViewState>(blank('initial'));
  readonly state = this.stateValue.asReadonly();
  private readonly boundIdentity = signal<{ id: string; generation: number } | null>(null);
  private readonly codeDraft = signal('');
  private readonly deliveryTypeValue = signal<'PICKUP' | 'DELIVERY'>('PICKUP');
  readonly deliveryType = this.deliveryTypeValue.asReadonly();
  private readonly deliveryValid = signal(true);
  private readonly permissionsBlocked = signal(false);
  private readonly operations = new Subject<Operation | null>();
  private active: Operation | null = null;
  private revision = 0;
  private initialized = false;
  private lastContext = '';
  private lastQuote: CheckoutQuoteResponse | null = null;

  readonly deliveryForm = new FormGroup({
    deliveryType: new FormControl<'PICKUP' | 'DELIVERY'>('PICKUP', { nonNullable: true,
      validators: [control => ['PICKUP', 'DELIVERY'].includes(control.value) ? null : { delivery: true }] }),
    address: new FormControl('', { nonNullable: true }),
    paymentMethod: new FormControl<'CASH'>('CASH', { nonNullable: true,
      validators: [Validators.required, control => control.value === 'CASH' ? null : { payment: true }] }),
  });
  readonly couponForm = new FormGroup({ code: new FormControl('', { nonNullable: true,
    validators: [control => normalizeCouponCode(control.value) ? null : { coupon: true }] }) });
  readonly customer = computed(() => {
    const user = this.auth.user(), bound = this.boundIdentity();
    return user?.role === 'CLIENT_ROLE' && user.id === bound?.id && this.auth.authenticationGeneration() === bound.generation ? user : null;
  });
  readonly pending = computed(() => ['loading', 'updating'].includes(this.state().phase));
  readonly tooManyLines = computed(() => this.cart.items().length > 100);
  private readonly itemsKey = computed(() => JSON.stringify(this.cart.items().map(item => ({ productId: item.productId.toLowerCase(), quantity: item.quantity }))));
  private readonly catalogKey = computed(() => JSON.stringify({ verified: this.cart.catalog.verified(), lines: this.cart.lines().map(line =>
    ({ id: line.productId, price: line.product?.price, name: line.product?.name, image: line.product?.image, issue: line.issue,
      category: line.product?.categoryId, activeCategory: line.product ? this.cart.catalog.getCategoryById(line.product.categoryId)?.active : false })) }));
  readonly quote = computed(() => {
    const state = this.state(), owner = this.boundIdentity();
    return state.phase === 'ready' && this.customer() && owner && state.context === this.contextKey()
      ? state.response : null;
  });
  readonly displayLines = computed(() => this.quote()?.quote.items ?? this.cart.lines().map(line => ({ productId: line.productId,
    name: line.display?.name ?? 'Producto del carrito', image: line.display?.image ?? '', quantity: line.quantity, unitPrice: null, lineSubtotal: null })));
  readonly canConfirmLater = computed(() => !!this.customer() && this.cart.canContinue() && !this.tooManyLines() &&
    !!this.quote() && this.quote()!.quote.coupon.status !== 'REJECTED' && this.deliveryValid() && !this.pending() && !this.permissionsBlocked());

  constructor() {
    this.operations.pipe(switchMap(operation => operation ? this.run(operation) : EMPTY), takeUntilDestroyed()).subscribe();
    this.deliveryForm.controls.deliveryType.valueChanges.pipe(takeUntilDestroyed()).subscribe(type => {
      this.deliveryTypeValue.set(type);
      const address = this.deliveryForm.controls.address;
      if (type === 'DELIVERY') address.setValidators([trimmedRequired, control => typeof control.value === 'string' && [...control.value.trim()].length <= 500 ? null : { addressLength: true }]); else address.clearValidators();
      address.updateValueAndValidity();
      this.deliveryValid.set(this.deliveryForm.valid);
    });
    this.deliveryForm.statusChanges.pipe(takeUntilDestroyed()).subscribe(() => this.deliveryValid.set(this.deliveryForm.valid));
    this.couponForm.controls.code.valueChanges.pipe(takeUntilDestroyed()).subscribe(value => {
      this.codeDraft.set(value);
      this.invalidate('stale', 'El código cambió. Aplica el cupón o retíralo para comprobar los importes.');
    });
    effect(() => {
      this.auth.user(); this.auth.authenticationGeneration(); this.itemsKey(); this.catalogKey(); this.codeDraft();
      untracked(() => this.synchronize());
    });
    effect(() => {
      const attempt = this.orders.attempt();
      untracked(() => {
        if (!attempt || this.handledOrder === attempt || attempt.phase !== 'rejected') return;
        this.handledOrder = attempt;
        if (attempt.cartRef !== this.cart.items() || (attempt.body.couponCode ?? '') !== (normalizeCouponCode(this.codeDraft()) ?? '')) return;
        if (attempt.freshQuote) {
          this.invalidate('initial'); this.lastQuote = attempt.freshQuote; this.lastContext = this.contextKey();
          this.stateValue.set({ phase: 'ready', response: attempt.freshQuote, context: this.contextKey(), message: attempt.message, issues: [], priceChanged: true });
        } else if (attempt.error?.code === 'CART_UNAVAILABLE') {
          this.invalidate('issues', attempt.message); this.stateValue.update(s => ({ ...s, issues: attempt.error?.issues ?? [] }));
        } else this.invalidate('error', attempt.message);
      });
    });
    this.destroyRef.onDestroy(() => { this.active = null; this.operations.complete(); this.resetDraft(); this.lastQuote = null; });
  }

  private contextKey(): string {
    return JSON.stringify([this.auth.user()?.id, this.auth.authenticationGeneration(), this.itemsKey(), this.codeDraft(), this.catalogKey()]);
  }

  private synchronize(): void {
    const session = this.auth.authenticationSnapshot(), previous = this.boundIdentity();
    if (!session || session.user.role !== 'CLIENT_ROLE') {
      this.boundIdentity.set(null); this.invalidate('session-lost', 'Se requiere una sesión de cliente vigente.');
      this.resetDraft(); this.lastQuote = null; this.initialized = false;
      if (!this.router.currentNavigation()) {
        const home = session?.user.role === 'ADMIN_ROLE' || this.auth.sessionEnd()?.reason === 'logout';
        void this.router.navigate(home ? ['/home'] : ['/login'], { replaceUrl: true, ...(home ? {} : { queryParams: { returnUrl: '/checkout' } }) });
      }
      return;
    }
    if (!previous || previous.id !== session.user.id || previous.generation !== session.generation) {
      this.invalidate('initial'); this.resetDraft(); this.lastQuote = null; this.initialized = false;
      this.boundIdentity.set({ id: session.user.id, generation: session.generation }); this.permissionsBlocked.set(false);
    }
    const context = this.contextKey();
    if (this.active && this.current(this.active)) { this.lastContext = context; return; }
    if (this.active?.refreshCatalog && this.active.itemsKey === this.itemsKey() && this.active.draft === this.codeDraft()) {
      this.lastContext = context; return;
    }
    if (!this.cart.items().length) { this.invalidate('initial'); this.lastContext = context; this.initialized = false; return; }
    if (this.tooManyLines()) {
      this.invalidate('issues', 'La cotización admite hasta 100 productos distintos por solicitud. Ajusta la selección en el carrito; no se ha eliminado ningún producto.');
      this.lastContext = context; this.initialized = true; return;
    }
    if (!this.initialized) { this.initialized = true; this.lastContext = context; this.startQuote(!this.cart.catalog.verified()); return; }
    if (context !== this.lastContext) {
      this.invalidate(this.cart.issueCount() ? 'issues' : 'stale', 'Cambió la selección o la información del catálogo. Actualiza la cotización.');
      this.lastContext = context;
    }
  }

  private invalidate(phase: Phase, message = ''): void {
    ++this.revision; this.active = null; this.operations.next(null); this.stateValue.set(blank(phase, message));
  }
  private resetDraft(): void {
    this.deliveryForm.reset({ deliveryType: 'PICKUP', address: '', paymentMethod: 'CASH' }, { emitEvent: false });
    this.deliveryForm.controls.address.clearValidators(); this.deliveryForm.controls.address.updateValueAndValidity({ emitEvent: false });
    this.deliveryTypeValue.set('PICKUP'); this.deliveryValid.set(true);
    this.couponForm.reset({ code: '' }, { emitEvent: false }); this.codeDraft.set('');
  }
  private current(owner: Operation): boolean {
    return this.active === owner && owner.revision === this.revision && this.auth.isCurrent(owner.generation) &&
      this.auth.user()?.id === owner.identity && this.auth.role() === 'CLIENT_ROLE' && this.itemsKey() === owner.itemsKey &&
      this.codeDraft() === owner.draft && (owner.refreshCatalog || this.catalogKey() === owner.catalogKey);
  }

  applyCoupon(): void {
    this.couponForm.markAllAsTouched();
    if (this.couponForm.invalid) return;
    const code = normalizeCouponCode(this.couponForm.controls.code.value)!;
    this.couponForm.controls.code.setValue(code, { emitEvent: false }); this.codeDraft.set(code);
    this.startQuote(false);
  }
  removeCoupon(): void {
    this.couponForm.reset({ code: '' }, { emitEvent: false }); this.codeDraft.set(''); this.startQuote(false);
  }
  updateQuote(): void { this.startQuote(true); }

  private startQuote(refreshCatalog: boolean): void {
    const session = this.auth.authenticationSnapshot();
    if (!session || session.user.role !== 'CLIENT_ROLE') { this.synchronize(); return; }
    if (!this.cart.items().length || this.tooManyLines()) return;
    const rawCode = this.codeDraft(), couponCode = rawCode.trim() ? normalizeCouponCode(rawCode) : null;
    if (rawCode.trim() && !couponCode) { this.couponForm.markAllAsTouched(); return; }
    const body = normalizeCheckoutRequest({ items: this.cart.items(), ...(couponCode ? { couponCode } : {}) });
    if (!body) { this.invalidate('issues', 'La selección no puede cotizarse. Revisa las cantidades en el carrito.'); return; }
    if (this.active && this.current(this.active)) return;
    const owner: Operation = { revision: ++this.revision, identity: session.user.id, generation: session.generation,
      itemsKey: this.itemsKey(), draft: rawCode, catalogKey: this.catalogKey(), body, refreshCatalog };
    this.active = owner; this.lastContext = this.contextKey();
    this.stateValue.set(blank(this.lastQuote ? 'updating' : 'loading', 'Comprobando productos e importes con el restaurante…'));
    this.operations.next(owner);
  }

  private run(owner: Operation): Observable<unknown> {
    const permission = this.permissionsBlocked() ? this.auth.getMe().pipe(timeout({ first: 10000 }), defaultIfEmpty(null),
      map(result => {
        if (!result || result.user.role !== 'CLIENT_ROLE') throw new HttpErrorResponse({ status: 403 });
        this.permissionsBlocked.set(false); return null;
      })) : of(null);
    return permission.pipe(
      switchMap(() => owner.refreshCatalog ? this.cart.refreshProducts() : of(null)),
      switchMap(() => {
        if (!this.current(owner)) return EMPTY;
        owner.catalogKey = this.catalogKey(); owner.refreshCatalog = false; this.lastContext = this.contextKey();
        return this.checkout.quoteCheckout(owner.body);
      }),
      tap(response => {
        if (!this.current(owner)) return;
        const changed = response.quote.items.some(line => {
          const old = this.lastQuote?.quote.items.find(item => item.productId === line.productId);
          const known = old?.unitPrice ?? this.cart.catalog.getProductById(line.productId)?.price;
          return known !== undefined && known !== line.unitPrice;
        });
        this.lastQuote = response; this.lastContext = this.contextKey();
        this.stateValue.set({ phase: 'ready', response, context: this.contextKey(), message: 'Cotización comprobada con el restaurante.', issues: [], priceChanged: changed });
      }),
      catchError((error: unknown) => this.handleError(error, owner)),
      finalize(() => {
        if (this.active !== owner) return;
        this.active = null;
        if (this.pending()) this.stateValue.set(blank('error', 'No fue posible completar la comprobación. Actualiza la cotización.'));
      }),
    );
  }

  private handleError(error: unknown, owner: Operation): Observable<never> {
    if (!this.current(owner)) return EMPTY;
    const status = error instanceof HttpErrorResponse ? error.status : 500;
    if (status === 401) { this.auth.invalidateIfCurrent(owner.generation); return EMPTY; }
    const body = error instanceof HttpErrorResponse ? error.error as CheckoutErrorResponse | null : null;
    const messages: Record<number, string> = {
      0: 'No se pudo comunicar con el servidor. Tu selección y formulario se conservan. Inténtalo nuevamente.',
      400: 'La selección o el código no son válidos. Revisa los datos antes de continuar.',
      403: 'No se pudo autorizar la cotización. Es necesario comprobar los permisos de la sesión.',
      413: 'La solicitud es demasiado grande. Revisa la selección del carrito.',
      415: 'El servidor no admite el formato de la solicitud.',
      500: 'No se pudo calcular la cotización. Inténtalo nuevamente.',
      502: 'El servidor devolvió una cotización incorrecta. Los importes no están confirmados.',
      503: 'El servicio está temporalmente indisponible. Tu selección y formulario se conservan.',
    };
    const unavailable = status === 409 && body?.code === 'CART_UNAVAILABLE';
    const message = unavailable ? 'Uno o más productos no están disponibles. Revisa las líneas indicadas y vuelve al carrito.' :
      status === 409 && body?.code === 'AMOUNT_OUT_OF_RANGE' ? 'Los importes no pueden calcularse de manera fiable. Corrige las cantidades en el carrito.' : messages[status] ?? messages[500]!;
    this.stateValue.set({ ...blank(unavailable ? 'issues' : 'error', message), issues: unavailable ? body.issues ?? [] : [] });
    if (status !== 403) return EMPTY;
    this.permissionsBlocked.set(true);
    return this.auth.getMe().pipe(timeout({ first: 10000 }), defaultIfEmpty(null), tap(result => {
      if (this.current(owner) && result?.user.role === 'CLIENT_ROLE') this.permissionsBlocked.set(false);
    }), catchError((failure: unknown) => {
      if (failure instanceof HttpErrorResponse && failure.status === 401) this.auth.invalidateIfCurrent(owner.generation);
      return EMPTY;
    }), switchMap(() => EMPTY));
  }

  addressError(): boolean {
    const control = this.deliveryForm.controls.address;
    return this.deliveryType() === 'DELIVERY' && control.invalid && (control.touched || control.dirty);
  }
  confirmOrder(): void {
    this.deliveryForm.markAllAsTouched();
    if (!this.canConfirm() || this.deliveryForm.invalid) return;
    const quote = this.quote()!.quote;
    if (quote.coupon.status === 'REJECTED') return;
    const form = this.deliveryForm.getRawValue();
    this.orders.createOrder({ items: this.cart.items(), ...(quote.coupon.status === 'APPLIED' ? { couponCode: quote.coupon.code } : {}),
      deliveryType: form.deliveryType, ...(form.deliveryType === 'DELIVERY' ? { address: form.address.trim() } : {}), paymentMethod: form.paymentMethod,
      acceptedQuote: quote as AcceptedQuote, idempotencyKey: crypto.randomUUID() }, this.cart.items()).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ error: () => {} });
  }
  retryOrder(): void { this.orders.retryOrder().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ error: () => {} }); }
  orderDate(value: string): string {
    return formatCouponDate(value);
  }
  lineIssue(id: string): string { return this.state().issues.find(issue => issue.productId === id)?.msg ?? ''; }
}
