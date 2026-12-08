import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, untracked } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { catchError, debounceTime, defaultIfEmpty, distinctUntilChanged, EMPTY, filter, finalize, map, Observable, Subject, switchMap, takeUntil, tap, timeout } from 'rxjs';
import { CouponDto, CouponFilters, CouponMutationResponse, DiscountType, CouponStatus, CreateCouponRequest, UpdateCouponRequest } from '../../interfaces/coupon.interface';
import { CouponService } from '../../services/coupon.service';
import { AuthService } from '../../services/auth.service';
import { RESTAURANT_TIME_ZONE, COUPON_STATUSES, couponStatusLabel, couponCode, couponDescription, couponMinimum, couponForm, couponDateToLocal, resolveCouponDate, normalizeCouponCode, parseCouponValue, parseMinimumAmount, formatCouponDate } from '../../validators/coupon.validators';

type Snapshot = NonNullable<ReturnType<AuthService['authenticationSnapshot']>>;
type StateFilter = 'all' | 'active' | 'inactive';
interface ListRequest { snapshot: Snapshot; epoch: number; filters: CouponFilters; recovery: boolean; }
interface DetailRequest { snapshot: Snapshot; epoch: number; id: string; edit: boolean; }

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, CurrencyPipe],
  selector: 'app-admin-coupons-page',
  styleUrl: './admin-coupons-page.css',
  templateUrl: './admin-coupons-page.html',
})
export class AdminCouponsPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(CouponService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly ownerGeneration = this.auth.authenticationSnapshot()?.generation;
  private readonly stop = new Subject<void>();
  private readonly listRequests = new Subject<ListRequest | null>();
  private readonly detailRequests = new Subject<DetailRequest | null>();
  private listEpoch = 0;
  private detailEpoch = 0;
  private requestedKey: string | null = null;
  private redirecting = false;
  readonly coupons = signal<readonly CouponDto[]>([]);
  readonly viewed = signal<CouponDto | null>(null);
  readonly editing = signal<CouponDto | null>(null);
  readonly editingId = signal<string | null>(null);
  readonly confirmation = signal<{ coupon: CouponDto; active: boolean } | null>(null);
  readonly creating = signal(false);
  readonly editorOpen = computed(() => this.creating() || this.editing() !== null);
  readonly evaluatedAt = signal('');
  readonly viewedAt = signal('');
  readonly zone = RESTAURANT_TIME_ZONE;
  readonly dateFields = ['startDate', 'endDate'] as const;
  readonly statuses = COUPON_STATUSES;
  readonly statusLabel = couponStatusLabel;
  readonly formatDate = formatCouponDate;
  readonly loading = signal(false);
  readonly hasLoaded = signal(false);
  readonly reading = signal(false);
  readonly saving = signal(false);
  readonly blocked = signal(false);
  readonly checkingPermissions = signal(false);
  readonly uncertain = signal(false);
  readonly conflict = signal(false);
  readonly searchPending = signal(false);
  readonly listError = signal('');
  readonly writeError = signal('');
  readonly detailError = signal('');
  readonly permissionError = signal('');
  readonly feedback = signal('');
  readonly q = signal('');
  readonly typeFilter = signal<'all' | DiscountType>('all');
  readonly temporalFilter = signal<'all' | CouponStatus>('all');
  readonly stateFilter = signal<StateFilter>('all');
  readonly search = new FormControl('', { nonNullable: true, validators: [control =>
    [...control.value.trim()].length <= 100 ? null : { searchLength: true }] });
  readonly form = new FormGroup({
    code: new FormControl('', { nonNullable: true, validators: [couponCode] }),
    description: new FormControl('', { nonNullable: true, validators: [couponDescription] }),
    discountType: new FormControl<DiscountType>('PERCENTAGE', { nonNullable: true }),
    value: new FormControl('', { nonNullable: true }),
    minimumAmount: new FormControl('0', { nonNullable: true, validators: [couponMinimum] }),
    startDate: new FormControl('', { nonNullable: true }),
    endDate: new FormControl('', { nonNullable: true }),
    active: new FormControl(true, { nonNullable: true }),
  }, { validators: [couponForm(() => this.editing())] });
  readonly hasAccess = computed(() => this.auth.role() === 'ADMIN_ROLE' && this.auth.authenticationGeneration() === this.ownerGeneration && !this.blocked());
  readonly busy = computed(() => this.saving() || this.checkingPermissions());
  readonly canFilter = computed(() => this.hasAccess() && !this.busy() && !this.editorOpen() && !this.confirmation() && !this.uncertain());
  readonly canChooseAction = computed(() => this.canFilter() && !this.loading() && !this.searchPending());
  readonly loadedCount = computed(() => this.coupons().length);

  constructor() {
    this.listRequests.pipe(switchMap(request => request ? this.service.getCoupons(request.filters).pipe(
      takeUntil(this.stop),
      tap(result => {
        if (!this.sameSession(request.snapshot) || request.epoch !== this.listEpoch) return;
        this.coupons.set(result.coupons); this.evaluatedAt.set(result.evaluatedAt); this.hasLoaded.set(true);
        if (request.recovery) { this.blocked.set(false); this.permissionError.set(''); }
        if (this.conflict() && !this.editing()) { this.confirmation.set(null); this.conflict.set(false); }
        if (this.uncertain()) {
          this.uncertain.set(false); this.conflict.set(!!this.editing()); this.confirmation.set(null);
          this.writeError.set('Listado comprobado. Revisa el resultado antes de repetir la operación; vuelve a consultar los datos del editor.');
        }
      }),
      catchError((error: unknown) => {
        if (this.sameSession(request.snapshot) && request.epoch === this.listEpoch) {
          if (request.recovery) {
            if (error instanceof HttpErrorResponse && error.status === 401) this.auth.invalidateIfCurrent(request.snapshot.generation);
            else this.permissionError.set('No se pudo comprobar el listado. Las operaciones permanecen bloqueadas; comprueba nuevamente los permisos.');
          } else if (!this.authorizationError(error, request.snapshot)) this.listError.set(this.errorMessage(error));
        }
        return EMPTY;
      }),
      finalize(() => { if (request.epoch === this.listEpoch) this.loading.set(false); }),
    ) : EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe();

    this.detailRequests.pipe(switchMap(request => request ? this.service.getCouponById(request.id).pipe(
      takeUntil(this.stop),
      tap(result => {
        if (!this.sameSession(request.snapshot) || request.epoch !== this.detailEpoch || !this.hasAccess()) return;
        this.detailError.set(''); this.conflict.set(false);
        this.viewedAt.set(result.evaluatedAt);
        if (request.edit) {
          this.creating.set(false); this.editing.set(result.coupon); this.editingId.set(result.coupon.id); this.viewed.set(null);
          this.form.reset({ code: result.coupon.code, description: result.coupon.description, discountType: result.coupon.discountType,
            value: String(result.coupon.value), minimumAmount: String(result.coupon.minimumAmount), active: result.coupon.active,
            startDate: couponDateToLocal(result.coupon.startDate) ?? '', endDate: couponDateToLocal(result.coupon.endDate) ?? '' }, { emitEvent: false });
          this.focus('#coupon-description');
        } else {
          this.clearEditor(); this.viewed.set(result.coupon); this.focus('#coupon-detail-title');
        }
      }),
      catchError((error: unknown) => {
        if (this.sameSession(request.snapshot) && request.epoch === this.detailEpoch && !this.authorizationError(error, request.snapshot)) {
          this.detailError.set(this.errorMessage(error));
        }
        return EMPTY;
      }),
      finalize(() => { if (request.epoch === this.detailEpoch) this.reading.set(false); }),
    ) : EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe();

    this.search.valueChanges.pipe(
      filter(() => this.canFilter()), map(value => value.trim()), distinctUntilChanged(),
      tap(value => { this.q.set(value); this.cancelList(); this.cancelDetail(); this.viewed.set(null); this.coupons.set([]); this.searchPending.set(true); }),
      debounceTime(300), takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => { this.searchPending.set(false); if (this.canFilter()) this.requestList(); });

    this.form.controls.discountType.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.form.controls.value.setValue(''); this.form.controls.value.markAsTouched();
    });

    effect(() => {
      const user = this.auth.user(), navigation = this.router.currentNavigation(), snapshot = this.auth.authenticationSnapshot();
      if (!snapshot || user?.role !== 'ADMIN_ROLE' || snapshot.generation !== this.ownerGeneration) untracked(() => {
        this.retire();
        if (!navigation && !this.redirecting) {
          this.redirecting = true;
          void this.router.navigate(snapshot ? ['/home'] : ['/login'], snapshot ? {} : { queryParams: { returnUrl: '/admin/cupones' }, replaceUrl: true });
        }
      });
    });
    this.destroyRef.onDestroy(() => this.retire());
    this.refresh();
  }

  private sameSession(snapshot: Snapshot): boolean {
    return !this.destroyRef.destroyed && snapshot.generation === this.ownerGeneration && this.auth.isCurrent(snapshot.generation) &&
      this.auth.user()?.id === snapshot.user.id && this.auth.role() === 'ADMIN_ROLE';
  }
  private snapshot(): Snapshot | null {
    const snapshot = this.auth.authenticationSnapshot();
    return snapshot && this.sameSession(snapshot) && this.hasAccess() ? snapshot : null;
  }
  private cancelList(): void { ++this.listEpoch; this.listRequests.next(null); this.loading.set(false); this.requestedKey = null; }
  private cancelDetail(): void { ++this.detailEpoch; this.detailRequests.next(null); this.reading.set(false); }
  private clearEditor(): void {
    this.creating.set(false); this.editing.set(null); this.editingId.set(null);
    this.form.reset({ code: '', description: '', discountType: 'PERCENTAGE', value: '', minimumAmount: '0', startDate: '', endDate: '', active: true }, { emitEvent: false });
  }
  private retire(): void {
    this.stop.next(); this.cancelList(); this.cancelDetail(); this.coupons.set([]); this.viewed.set(null); this.clearEditor(); this.confirmation.set(null);
  }
  private filters(): CouponFilters {
    return { ...(this.q() ? { q: this.q() } : {}), ...(this.typeFilter() === 'all' ? {} : { discountType: this.typeFilter() as DiscountType }),
      ...(this.stateFilter() === 'all' ? {} : { active: this.stateFilter() === 'active' }),
      ...(this.temporalFilter() === 'all' ? {} : { status: this.temporalFilter() as CouponStatus }) };
  }
  refresh(): void { this.requestList(true); }
  private requestList(force = false): void {
    const snapshot = this.snapshot();
    if (snapshot && !this.busy()) this.loadList(snapshot, force);
  }
  private loadList(snapshot: Snapshot, force = false, recovery = false): void {
    if (this.search.invalid) { this.listError.set('La búsqueda admite como máximo 100 puntos de código Unicode.'); return; }
    const filters = this.filters(), key = JSON.stringify(filters);
    if (!force && key === this.requestedKey) return;
    this.cancelList(); this.cancelDetail(); this.requestedKey = key;
    this.coupons.set([]); this.listError.set(''); this.loading.set(true);
    this.listRequests.next({ snapshot, epoch: this.listEpoch, filters, recovery });
  }
  selectType(value: string): void {
    if (!this.canFilter() || !['all', 'PERCENTAGE', 'FIXED_AMOUNT'].includes(value) || value === this.typeFilter()) return;
    this.typeFilter.set(value as 'all' | DiscountType); this.viewed.set(null); this.requestList();
  }
  selectTemporal(value: string): void {
    if (!this.canFilter() || !['all', ...this.statuses].includes(value) || value === this.temporalFilter()) return;
    this.temporalFilter.set(value as 'all' | CouponStatus); this.viewed.set(null); this.requestList();
  }
  selectState(value: string): void {
    if (!this.canFilter() || !['all', 'active', 'inactive'].includes(value) || value === this.stateFilter()) return;
    this.stateFilter.set(value as StateFilter); this.viewed.set(null); this.requestList();
  }
  consult(user: CouponDto): void { if (this.canChooseAction()) this.loadDetail(user.id, false); }
  edit(user: CouponDto): void { if (this.canChooseAction()) this.loadDetail(user.id, true); }
  reloadEditor(): void { if (this.editingId() && !this.busy()) this.loadDetail(this.editingId()!, true); }
  private loadDetail(id: string, edit: boolean): void {
    const snapshot = this.snapshot(); if (!snapshot) return;
    this.cancelDetail(); this.viewed.set(null); this.reading.set(true); this.detailError.set(''); this.writeError.set('');
    this.detailRequests.next({ snapshot, epoch: this.detailEpoch, id, edit });
  }
  closePanel(): void {
    if (this.busy()) return;
    this.cancelDetail(); this.viewed.set(null); this.clearEditor(); this.confirmation.set(null); this.conflict.set(false); this.detailError.set(''); this.writeError.set('');
  }
  create(): void {
    if (!this.canChooseAction()) return;
    this.cancelDetail(); this.clearEditor(); this.viewed.set(null); this.confirmation.set(null);
    this.writeError.set(''); this.feedback.set(''); this.conflict.set(false); this.creating.set(true); this.focus('#coupon-code');
  }
  fieldInvalid(name: keyof typeof this.form.controls): boolean {
    const control = this.form.controls[name];
    return (control.invalid || this.form.hasError(name) || (name === 'endDate' && this.form.hasError('period'))) && (control.touched || control.dirty);
  }
  save(): void {
    const original = this.editing(), id = this.editingId();
    if (!this.editorOpen() || !this.snapshot() || this.busy() || this.reading() || this.uncertain() || this.conflict()) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.writeError.set('Revisa los campos indicados y la vigencia.');
      const first = (Object.keys(this.form.controls) as (keyof typeof this.form.controls)[]).find(key => this.fieldInvalid(key));
      if (first) this.focus('#coupon-' + first); return;
    }
    const raw = this.form.getRawValue();
    const data: CreateCouponRequest = {
      code: normalizeCouponCode(raw.code)!, description: raw.description.trim(), discountType: raw.discountType,
      value: parseCouponValue(raw.discountType, raw.value)!, minimumAmount: parseMinimumAmount(raw.minimumAmount)!, active: raw.active,
      startDate: resolveCouponDate(raw.startDate, original?.startDate)!, endDate: resolveCouponDate(raw.endDate, original?.endDate)!,
    };
    if (this.creating()) { this.mutate(this.service.createCoupon(data), 'Cupón creado correctamente.'); return; }
    if (!original || !id) return;
    const changes: UpdateCouponRequest = {};
    for (const key of ['description', 'discountType', 'value', 'minimumAmount', 'active', 'startDate', 'endDate'] as const) {
      if (data[key] !== original[key]) Object.assign(changes, { [key]: data[key] });
    }
    if (data.discountType !== original.discountType) changes.value = data.value;
    if (!Object.keys(changes).length) { this.writeError.set('No hay cambios para guardar.'); return; }
    this.mutate(this.service.updateCoupon(id, changes), 'Cupón actualizado correctamente.');
  }
  askState(coupon: CouponDto, active: boolean): void {
    if (!this.canChooseAction()) return;
    this.cancelDetail(); this.viewed.set(null); this.confirmation.set({ coupon, active });
    this.writeError.set(''); this.feedback.set(''); this.focus('.confirm-state');
  }
  confirmState(): void {
    const selection = this.confirmation();
    if (!selection || !this.snapshot() || this.busy() || this.uncertain() || this.conflict()) return;
    this.mutate(selection.active ? this.service.reactivateCoupon(selection.coupon.id) : this.service.deactivateCoupon(selection.coupon.id),
      selection.active ? 'Cupón reactivado correctamente. La vigencia se conserva.' : 'Cupón desactivado correctamente.');
  }
  private mutate(operation: Observable<CouponMutationResponse>, message: string): void {
    const snapshot = this.snapshot(); if (!snapshot || this.busy()) return;
    this.cancelList(); this.cancelDetail(); this.saving.set(true); this.feedback.set(''); this.writeError.set(''); this.form.disable({ emitEvent: false });
    operation.pipe(takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.saving.set(false); this.form.enable({ emitEvent: false }); }),
    ).subscribe({
      next: () => {
        if (!this.sameSession(snapshot) || !this.hasAccess()) return;
        this.clearEditor(); this.viewed.set(null); this.confirmation.set(null); this.conflict.set(false); this.feedback.set(message); this.loadList(snapshot, true);
      },
      error: (error: unknown) => {
        if (!this.sameSession(snapshot) || this.authorizationError(error, snapshot)) return;
        const status = error instanceof HttpErrorResponse ? error.status : undefined;
        this.conflict.set(status === 409 && !this.creating()); this.uncertain.set(status === undefined || status === 0 || status >= 500);
        this.writeError.set(this.uncertain() ? 'No fue posible confirmar el resultado. El cambio podría haberse aplicado. Comprueba el listado antes de repetir la operación.' : this.errorMessage(error));
      },
    });
  }
  private authorizationError(error: unknown, snapshot: Snapshot): boolean {
    if (!(error instanceof HttpErrorResponse)) return false;
    if (error.status === 401) { this.auth.invalidateIfCurrent(snapshot.generation); return true; }
    if (error.status !== 403) return false;
    this.blocked.set(true); this.cancelList(); this.cancelDetail(); this.coupons.set([]); this.viewed.set(null); this.clearEditor(); this.confirmation.set(null);
    this.permissionError.set('El servidor rechazó la operación. Comprobaremos tus permisos y el listado antes de permitir nuevas operaciones.');
    this.checkPermissions(); return true;
  }
  checkPermissions(): void {
    const snapshot = this.auth.authenticationSnapshot();
    if (!snapshot || !this.sameSession(snapshot) || this.checkingPermissions() || this.loading()) return;
    this.checkingPermissions.set(true);
    this.auth.getMe().pipe(timeout({ first: 10000 }), defaultIfEmpty(null), takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
      finalize(() => this.checkingPermissions.set(false)),
    ).subscribe({
      next: result => {
        if (!this.sameSession(snapshot)) return;
        if (result?.user.role === 'ADMIN_ROLE') this.loadList(snapshot, true, true);
        else this.permissionError.set('No fue posible verificar los permisos. El acceso permanece bloqueado.');
      },
      error: (error: unknown) => {
        if (!this.sameSession(snapshot)) return;
        if (error instanceof HttpErrorResponse && error.status === 401) this.auth.invalidateIfCurrent(snapshot.generation);
        else this.permissionError.set('No fue posible verificar los permisos. El acceso permanece bloqueado; compruébalos nuevamente.');
      },
    });
  }
  private focus(selector: string): void { afterNextRender(() => this.element.nativeElement.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector }); }
  private errorMessage(error: unknown): string {
    switch (error instanceof HttpErrorResponse ? error.status : undefined) {
      case 400: return 'Revisa los datos, el identificador o los filtros enviados.';
      case 403: return 'No tienes permisos para administrar cupones.';
      case 404: return 'El cupón ya no existe. Comprueba nuevamente el listado.';
      case 409: return this.creating() ? 'El código ya está reservado, incluso si el cupón está inactivo. Elige otro código.' : 'El cupón cambió durante la operación. Vuelve a consultar sus datos antes de guardar.';
      case 413: return 'La solicitud es demasiado grande.';
      case 0: return 'No fue posible comunicarse con el servidor.';
      case 503: return 'El servicio está temporalmente no disponible.';
      default: return 'No fue posible obtener una respuesta válida. Inténtalo nuevamente.';
    }
  }
}
