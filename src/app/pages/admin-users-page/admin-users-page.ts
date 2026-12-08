import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { catchError, debounceTime, defaultIfEmpty, distinctUntilChanged, EMPTY, filter, finalize, map, Observable, Subject, switchMap, takeUntil, tap, timeout } from 'rxjs';
import { AdminUserDto, AdminUserFilters, UserMutationResponse } from '../../interfaces/user.interface';
import { AdminUserService } from '../../services/admin-user.service';
import { AuthService } from '../../services/auth.service';
import { trimmedRequired } from '../../validators/auth.validators';

type Snapshot = NonNullable<ReturnType<AuthService['authenticationSnapshot']>>;
type StateFilter = 'all' | 'active' | 'inactive';
interface ListRequest { snapshot: Snapshot; epoch: number; filters: AdminUserFilters; recovery: boolean; }
interface DetailRequest { snapshot: Snapshot; epoch: number; id: string; edit: boolean; }

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  selector: 'app-admin-users-page',
  styleUrl: './admin-users-page.css',
  templateUrl: './admin-users-page.html',
})
export class AdminUsersPage {
  readonly auth = inject(AuthService);
  private readonly service = inject(AdminUserService);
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
  readonly users = signal<readonly AdminUserDto[]>([]);
  readonly viewed = signal<AdminUserDto | null>(null);
  readonly editing = signal<AdminUserDto | null>(null);
  readonly editingId = signal<string | null>(null);
  readonly confirmation = signal<{ user: AdminUserDto; active: boolean } | null>(null);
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
  readonly roleFilter = signal<'all' | AdminUserDto['role']>('all');
  readonly stateFilter = signal<StateFilter>('all');
  readonly search = new FormControl('', { nonNullable: true, validators: [control =>
    [...control.value.trim()].length <= 100 ? null : { searchLength: true }] });
  readonly form = new FormGroup({
    firstName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    lastName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    phone: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
  });
  readonly hasAccess = computed(() => this.auth.role() === 'ADMIN_ROLE' && this.auth.authenticationGeneration() === this.ownerGeneration && !this.blocked());
  readonly busy = computed(() => this.saving() || this.checkingPermissions());
  readonly canFilter = computed(() => this.hasAccess() && !this.busy() && !this.editing() && !this.confirmation() && !this.uncertain());
  readonly canChooseAction = computed(() => this.canFilter() && !this.loading() && !this.searchPending());
  readonly loadedCount = computed(() => this.users().length);

  constructor() {
    this.listRequests.pipe(switchMap(request => request ? this.service.getUsers(request.filters).pipe(
      takeUntil(this.stop),
      tap(result => {
        if (!this.sameSession(request.snapshot) || request.epoch !== this.listEpoch) return;
        this.users.set(result.users); this.hasLoaded.set(true);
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

    this.detailRequests.pipe(switchMap(request => request ? this.service.getUserById(request.id).pipe(
      takeUntil(this.stop),
      tap(result => {
        if (!this.sameSession(request.snapshot) || request.epoch !== this.detailEpoch || !this.hasAccess()) return;
        this.detailError.set(''); this.conflict.set(false);
        if (request.edit && result.user.role === 'CLIENT_ROLE') {
          this.editing.set(result.user); this.editingId.set(result.user.id); this.viewed.set(null);
          this.form.reset({ firstName: result.user.firstName, lastName: result.user.lastName, phone: result.user.phone });
          this.focus('#user-firstName');
        } else {
          this.clearEditor(); this.viewed.set(result.user);
          if (request.edit) { this.writeError.set('La cuenta ahora es administradora y es de solo lectura.'); this.loadList(request.snapshot, true); }
          this.focus('#user-detail-title');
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
      tap(value => { this.q.set(value); this.cancelList(); this.cancelDetail(); this.viewed.set(null); this.users.set([]); this.searchPending.set(true); }),
      debounceTime(300), takeUntilDestroyed(this.destroyRef),
    ).subscribe(() => { this.searchPending.set(false); if (this.canFilter()) this.requestList(); });

    effect(() => {
      const user = this.auth.user(), navigation = this.router.currentNavigation(), snapshot = this.auth.authenticationSnapshot();
      if (!snapshot || user?.role !== 'ADMIN_ROLE' || snapshot.generation !== this.ownerGeneration) untracked(() => {
        this.retire();
        if (!navigation && !this.redirecting) {
          this.redirecting = true;
          void this.router.navigate(snapshot ? ['/home'] : ['/login'], snapshot ? {} : { queryParams: { returnUrl: '/admin/usuarios' }, replaceUrl: true });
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
  private clearEditor(): void { this.editing.set(null); this.editingId.set(null); this.form.reset({ firstName: '', lastName: '', phone: '' }); }
  private retire(): void {
    this.stop.next(); this.cancelList(); this.cancelDetail(); this.users.set([]); this.viewed.set(null); this.clearEditor(); this.confirmation.set(null);
  }
  private filters(): AdminUserFilters {
    return { ...(this.q() ? { q: this.q() } : {}), ...(this.roleFilter() === 'all' ? {} : { role: this.roleFilter() as AdminUserDto['role'] }),
      ...(this.stateFilter() === 'all' ? {} : { active: this.stateFilter() === 'active' }) };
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
    this.users.set([]); this.listError.set(''); this.loading.set(true);
    this.listRequests.next({ snapshot, epoch: this.listEpoch, filters, recovery });
  }
  selectRole(value: string): void {
    if (!this.canFilter() || !['all', 'CLIENT_ROLE', 'ADMIN_ROLE'].includes(value) || value === this.roleFilter()) return;
    this.roleFilter.set(value as 'all' | AdminUserDto['role']); this.viewed.set(null); this.requestList();
  }
  selectState(value: string): void {
    if (!this.canFilter() || !['all', 'active', 'inactive'].includes(value) || value === this.stateFilter()) return;
    this.stateFilter.set(value as StateFilter); this.viewed.set(null); this.requestList();
  }
  consult(user: AdminUserDto): void { if (this.canChooseAction()) this.loadDetail(user.id, false); }
  edit(user: AdminUserDto): void { if (this.canChooseAction() && user.role === 'CLIENT_ROLE') this.loadDetail(user.id, true); }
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
  fieldInvalid(name: 'firstName' | 'lastName' | 'phone'): boolean {
    const control = this.form.controls[name]; return control.invalid && (control.touched || control.dirty);
  }
  save(): void {
    const original = this.editing(), id = this.editingId();
    if (!original || !id || original.role !== 'CLIENT_ROLE' || !this.snapshot() || this.busy() || this.reading() || this.uncertain() || this.conflict()) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) { this.writeError.set('Revisa los campos indicados.'); this.focus('#user-' + (['firstName', 'lastName', 'phone'] as const).find(key => this.form.controls[key].invalid)); return; }
    const changes: { firstName?: string; lastName?: string; phone?: string } = {};
    for (const key of ['firstName', 'lastName', 'phone'] as const) if (this.form.controls[key].value.trim() !== original[key]) changes[key] = this.form.controls[key].value.trim();
    if (!Object.keys(changes).length) { this.writeError.set('No hay cambios personales para guardar.'); return; }
    this.mutate(this.service.updateUser(id, changes), 'Usuario actualizado correctamente.');
  }
  askState(user: AdminUserDto, active: boolean): void {
    if (!this.canChooseAction() || user.role !== 'CLIENT_ROLE') return;
    this.cancelDetail(); this.viewed.set(null); this.confirmation.set({ user, active }); this.writeError.set(''); this.feedback.set(''); this.focus('.confirm-state');
  }
  confirmState(): void {
    const selection = this.confirmation();
    if (!selection || selection.user.role !== 'CLIENT_ROLE' || !this.snapshot() || this.busy() || this.uncertain() || this.conflict()) return;
    this.mutate(selection.active ? this.service.reactivateUser(selection.user.id) : this.service.deactivateUser(selection.user.id),
      selection.active ? 'Usuario reactivado correctamente.' : 'Usuario desactivado correctamente.');
  }
  private mutate(operation: Observable<UserMutationResponse>, message: string): void {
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
        this.conflict.set(status === 409); this.uncertain.set(status === undefined || status === 0 || status >= 500);
        this.writeError.set(this.uncertain() ? 'No fue posible confirmar el resultado. El cambio podría haberse aplicado. Comprueba el listado antes de repetir la operación.' : this.errorMessage(error));
      },
    });
  }
  private authorizationError(error: unknown, snapshot: Snapshot): boolean {
    if (!(error instanceof HttpErrorResponse)) return false;
    if (error.status === 401) { this.auth.invalidateIfCurrent(snapshot.generation); return true; }
    if (error.status !== 403) return false;
    this.blocked.set(true); this.cancelList(); this.cancelDetail(); this.users.set([]); this.viewed.set(null); this.clearEditor(); this.confirmation.set(null);
    this.permissionError.set('El servidor rechazó la operación. Comprobaremos tus permisos y el listado; una cuenta objetivo también puede ser de solo lectura.');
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
      case 403: return 'No se permite modificar esta cuenta.';
      case 404: return 'El usuario ya no existe. Comprueba nuevamente el listado.';
      case 409: return 'La cuenta cambió o existe un conflicto. Vuelve a consultar sus datos antes de guardar.';
      case 413: return 'La solicitud es demasiado grande.';
      case 0: return 'No fue posible comunicarse con el servidor.';
      case 503: return 'El servicio está temporalmente no disponible.';
      default: return 'No fue posible obtener una respuesta válida. Inténtalo nuevamente.';
    }
  }
}
