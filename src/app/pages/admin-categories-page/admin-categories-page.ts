import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { catchError, defaultIfEmpty, EMPTY, finalize, Observable, Subject, switchMap, takeUntil, timeout, tap } from 'rxjs';
import { Category, CategoryMutationResponse, CATEGORY_IMAGE_OPTIONS } from '../../interfaces/category.interface';
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product';
import { CategoryService } from '../../services/category.service';
import { trimmedRequired } from '../../validators/auth.validators';

type Snapshot = NonNullable<ReturnType<AuthService['authenticationSnapshot']>>;
type Filter = 'all' | 'active' | 'inactive';
interface ListRequest { snapshot: Snapshot; epoch: number; filter: Filter; }

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  selector: 'app-admin-categories-page',
  styleUrl: './admin-categories-page.css',
  templateUrl: './admin-categories-page.html',
})
export class AdminCategoriesPage {
  readonly auth = inject(AuthService);
  private readonly catalog = inject(ProductService);
  private readonly service = inject(CategoryService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly ownerGeneration = this.auth.authenticationSnapshot()?.generation;
  private readonly stop = new Subject<void>();
  private readonly listRequests = new Subject<ListRequest | null>();
  private listEpoch = 0;
  private redirecting = false;
  readonly categories = signal<readonly Category[]>([]);
  readonly filter = signal<Filter>('all');
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly editLoading = signal(false);
  readonly blocked = signal(false);
  readonly checkingPermissions = signal(false);
  readonly listError = signal('');
  readonly writeError = signal('');
  readonly permissionError = signal('');
  readonly feedback = signal('');
  readonly uncertain = signal(false);
  readonly editor = signal<'none' | 'create' | 'edit'>('none');
  readonly editingId = signal<string | null>(null);
  readonly confirmation = signal<Category | null>(null);
  readonly imageOptions = CATEGORY_IMAGE_OPTIONS;
  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    description: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    image: new FormControl<string>(CATEGORY_IMAGE_OPTIONS[3].value, { nonNullable: true, validators: [control =>
      CATEGORY_IMAGE_OPTIONS.some(option => option.value === control.value) ? null : { image: true }] }),
    active: new FormControl(true, { nonNullable: true }),
  });
  readonly preview = toSignal(this.form.controls.image.valueChanges, { initialValue: this.form.controls.image.value });
  readonly hasAccess = computed(() => this.auth.role() === 'ADMIN_ROLE' && this.auth.authenticationGeneration() === this.ownerGeneration && !this.blocked());
  readonly busy = computed(() => this.saving() || this.editLoading() || this.checkingPermissions());
  readonly canChooseAction = computed(() => this.hasAccess() && !this.busy() && this.editor() === 'none' && !this.confirmation() && !this.uncertain());
  readonly loadedCount = computed(() => this.categories().length);

  constructor() {
    this.listRequests.pipe(
      switchMap(request => request ? this.service.getAdminCategories(request.filter === 'all' ? undefined : request.filter === 'active').pipe(
        catchError((error: unknown) => {
          if (this.sameSession(request.snapshot) && request.epoch === this.listEpoch) {
            if (!this.authorizationError(error, request.snapshot)) this.listError.set(this.errorMessage(error));
          }
          return EMPTY;
        }),
        finalize(() => { if (request.epoch === this.listEpoch) this.loading.set(false); }),
        // request permanece en este cierre: una lectura anterior no puede escribir en el filtro nuevo.
        tap(result => {
          if (this.sameSession(request.snapshot) && request.epoch === this.listEpoch && this.hasAccess()) {
            this.categories.set(result.categories);
            if (this.uncertain()) {
              this.uncertain.set(false);
              this.writeError.set('Listado comprobado. Revisa el resultado antes de repetir la operación.');
            }
          }
        }),
      ) : EMPTY),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();

    effect(() => {
      const user = this.auth.user();
      const navigation = this.router.currentNavigation();
      const snapshot = this.auth.authenticationSnapshot();
      if (!snapshot || user?.role !== 'ADMIN_ROLE' || snapshot.generation !== this.ownerGeneration) {
        untracked(() => {
          this.retire();
          // Una navegación ya iniciada, incluido logout del Header, tiene prioridad.
          if (!navigation && !this.redirecting) {
            this.redirecting = true;
            void this.router.navigate(snapshot ? ['/home'] : ['/login'], snapshot ? {} : {
              queryParams: { returnUrl: '/admin/categorias' }, replaceUrl: true,
            });
          }
        });
      }
    });
    this.destroyRef.onDestroy(() => this.retire());
    this.refresh();
  }

  private sameSession(snapshot: Snapshot): boolean {
    return !this.destroyRef.destroyed && this.ownerGeneration === snapshot.generation && this.auth.isCurrent(snapshot.generation) &&
      this.auth.user()?.id === snapshot.user.id;
  }

  private snapshot(): Snapshot | null {
    const snapshot = this.auth.authenticationSnapshot();
    return snapshot && this.sameSession(snapshot) && this.hasAccess() ? snapshot : null;
  }

  private cancelList(): void {
    ++this.listEpoch;
    this.listRequests.next(null);
    this.loading.set(false);
  }

  private retire(): void {
    this.stop.next();
    this.cancelList();
    this.categories.set([]);
    this.clearEditor();
    this.confirmation.set(null);
  }

  refresh(): void {
    const snapshot = this.snapshot();
    if (!snapshot || this.saving()) return;
    this.loadList(snapshot);
  }

  private loadList(snapshot: Snapshot): void {
    const request = { snapshot, epoch: ++this.listEpoch, filter: this.filter() };
    this.categories.set([]);
    this.listError.set('');
    this.loading.set(true);
    this.listRequests.next(request);
  }

  selectFilter(filter: Filter): void {
    if (this.busy() || !this.hasAccess() || !['all', 'active', 'inactive'].includes(filter) || filter === this.filter()) return;
    this.filter.set(filter);
    this.refresh();
  }

  create(): void {
    if (!this.canChooseAction() || !this.snapshot()) return;
    this.clearEditor();
    this.feedback.set('');
    this.editor.set('create');
    this.focus('#category-name');
  }

  edit(category: Category): void {
    const snapshot = this.snapshot();
    if (!snapshot || !this.canChooseAction()) return;
    this.editLoading.set(true);
    this.writeError.set('');
    this.feedback.set('');
    this.service.getAdminCategoryById(category.id).pipe(
      finalize(() => this.editLoading.set(false)), takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: result => {
        if (!this.sameSession(snapshot) || !this.hasAccess()) return;
        const current = result.category;
        this.form.reset({ name: current.name, description: current.description, image: current.image, active: current.active });
        this.editingId.set(current.id);
        this.editor.set('edit');
        this.focus('#category-name');
      },
      error: (error: unknown) => {
        if (this.sameSession(snapshot) && !this.authorizationError(error, snapshot)) this.writeError.set(this.errorMessage(error));
      },
    });
  }

  cancel(): void {
    if (this.busy()) return;
    this.clearEditor();
    this.confirmation.set(null);
    this.writeError.set('');
    this.uncertain.set(false);
  }

  private clearEditor(): void {
    this.editor.set('none');
    this.editingId.set(null);
    this.form.reset({ name: '', description: '', image: CATEGORY_IMAGE_OPTIONS[3].value, active: true });
  }

  fieldInvalid(name: 'name' | 'description' | 'image'): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  save(): void {
    if (!this.snapshot() || this.busy() || this.editor() === 'none' || this.uncertain()) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.writeError.set('Revisa los campos indicados. No se enviaron cambios.');
      this.focus('#category-' + (['name', 'description', 'image'] as const).find(name => this.form.controls[name].invalid));
      return;
    }
    const body = this.form.getRawValue();
    const id = this.editingId();
    this.mutate(id ? this.service.updateCategory(id, body) : this.service.createCategory(body),
      id ? 'Categoría actualizada correctamente.' : 'Categoría creada correctamente.');
  }

  askDeactivate(category: Category): void {
    if (!this.canChooseAction()) return;
    this.confirmation.set(category);
    this.writeError.set('');
    this.focus('.confirm-deactivate');
  }

  confirmDeactivate(): void {
    const category = this.confirmation();
    if (!category || !this.snapshot() || this.busy() || this.uncertain()) return;
    this.mutate(this.service.deactivateCategory(category.id), 'Categoría desactivada correctamente.');
  }

  reactivate(category: Category): void {
    if (!this.canChooseAction()) return;
    this.mutate(this.service.reactivateCategory(category.id), 'Categoría reactivada correctamente.');
  }

  private mutate(operation: Observable<CategoryMutationResponse>, success: string): void {
    const snapshot = this.snapshot();
    if (!snapshot || this.busy()) return;
    this.cancelList();
    this.saving.set(true);
    this.feedback.set('');
    this.writeError.set('');
    this.form.disable({ emitEvent: false });
    operation.pipe(
      finalize(() => { this.saving.set(false); this.form.enable({ emitEvent: false }); }),
      takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: () => {
        if (!this.sameSession(snapshot) || !this.hasAccess()) return;
        this.catalog.invalidate();
        this.clearEditor();
        this.confirmation.set(null);
        this.feedback.set(success);
        this.loadList(snapshot);
      },
      error: (error: unknown) => {
        if (!this.sameSession(snapshot) || this.authorizationError(error, snapshot)) return;
        const status = error instanceof HttpErrorResponse ? error.status : undefined;
        const uncertain = status === 0 || status === undefined || status >= 500;
        if (uncertain) this.catalog.invalidate(true);
        this.uncertain.set(uncertain);
        this.writeError.set(uncertain ? 'No fue posible confirmar el resultado. El cambio podría haberse aplicado. Comprueba el listado antes de repetirlo.' : this.errorMessage(error));
      },
    });
  }

  private authorizationError(error: unknown, snapshot: Snapshot): boolean {
    if (!(error instanceof HttpErrorResponse)) return false;
    if (error.status === 401) { this.auth.invalidateIfCurrent(snapshot.generation); return true; }
    if (error.status !== 403) return false;
    this.blocked.set(true);
    this.retire();
    this.permissionError.set('El servidor rechazó los permisos administrativos. Estamos comprobando tu cuenta.');
    this.checkPermissions();
    return true;
  }

  checkPermissions(): void {
    const snapshot = this.auth.authenticationSnapshot();
    if (!snapshot || !this.sameSession(snapshot) || this.checkingPermissions()) return;
    this.checkingPermissions.set(true);
    this.auth.getMe().pipe(
      timeout({ first: 10000 }), defaultIfEmpty(null),
      finalize(() => this.checkingPermissions.set(false)), takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: result => {
        if (!this.sameSession(snapshot)) return;
        if (result?.user.role === 'ADMIN_ROLE') {
          this.blocked.set(false);
          this.permissionError.set('');
          this.refresh();
        } else if (!result) this.permissionError.set('No fue posible verificar los permisos. El acceso permanece bloqueado.');
        // Un cambio a cliente lo retira el único effect encargado de navegar.
      },
      error: (error: unknown) => {
        if (!this.sameSession(snapshot)) return;
        if (error instanceof HttpErrorResponse && error.status === 401) this.auth.invalidateIfCurrent(snapshot.generation);
        else this.permissionError.set('No fue posible verificar los permisos. El acceso permanece bloqueado; puedes comprobarlos nuevamente.');
      },
    });
  }

  private focus(selector: string): void {
    afterNextRender(() => this.element.nativeElement.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }

  private errorMessage(error: unknown): string {
    const status = error instanceof HttpErrorResponse ? error.status : undefined;
    switch (status) {
      case 400: return 'Revisa los datos o el filtro enviados.';
      case 404: return 'La categoría ya no existe. Comprueba nuevamente el listado.';
      case 409: return 'Ya existe una categoría con ese nombre, incluso si está inactiva.';
      case 413: return 'La solicitud es demasiado grande. Reduce los datos enviados.';
      case 0: return 'No fue posible comunicarse con el servidor.';
      case 503: return 'El servicio está temporalmente no disponible.';
      default: return 'No fue posible obtener una respuesta válida. Inténtalo nuevamente.';
    }
  }
}
