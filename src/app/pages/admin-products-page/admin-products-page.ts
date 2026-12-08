import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, signal, untracked } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { catchError, defaultIfEmpty, EMPTY, finalize, Observable, Subject, switchMap, takeUntil, timeout, tap } from 'rxjs';
import { Category } from '../../interfaces/category.interface';
import { Product, ProductFilters, ProductMutationResponse, PRODUCT_IMAGE_OPTIONS } from '../../interfaces/product.interface';
import { productPrice, parseProductPrice } from '../../validators/product.validators';
import { ProductApiService } from '../../services/product-api.service';
import { AuthService } from '../../services/auth.service';
import { ProductService } from '../../services/product';
import { CategoryService } from '../../services/category.service';
import { trimmedRequired } from '../../validators/auth.validators';

type Snapshot = NonNullable<ReturnType<AuthService['authenticationSnapshot']>>;
type Filter = 'all' | 'active' | 'inactive';
interface ListRequest { snapshot: Snapshot; epoch: number; filters: ProductFilters; }

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink, CurrencyPipe],
  selector: 'app-admin-products-page',
  styleUrl: './admin-products-page.css',
  templateUrl: './admin-products-page.html',
})
export class AdminProductsPage {
  readonly auth = inject(AuthService);
  private readonly catalog = inject(ProductService);
  private readonly service = inject(ProductApiService);
  private readonly categoryService = inject(CategoryService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly ownerGeneration = this.auth.authenticationSnapshot()?.generation;
  private readonly stop = new Subject<void>();
  private readonly listRequests = new Subject<ListRequest | null>();
  private listEpoch = 0;
  private redirecting = false;
  readonly products = signal<readonly Product[]>([]);
  readonly categories = signal<readonly Category[]>([]);
  readonly categoriesReady = signal(false);
  readonly categoriesLoading = signal(false);
  readonly categoriesError = signal('');
  private categoryEpoch = 0;
  private readonly categoryRequests = new Subject<{ snapshot: Snapshot; epoch: number } | null>();
  readonly categoryFilter = signal('');
  readonly availabilityFilter = signal<Filter>('all');
  readonly editingCategoryId = signal<string | null>(null);
  readonly activeCategories = computed(() => this.categories().filter(category => category.active));
  readonly assignableCategories = computed(() => this.categories().filter(category => category.active || category.id.toLowerCase() === this.editingCategoryId()?.toLowerCase()));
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
  readonly confirmation = signal<Product | null>(null);
  readonly imageOptions = PRODUCT_IMAGE_OPTIONS;
  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    description: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    image: new FormControl<string>(PRODUCT_IMAGE_OPTIONS[0].value, { nonNullable: true, validators: [control =>
      PRODUCT_IMAGE_OPTIONS.some(option => option.value === control.value) ? null : { image: true }] }),
    price: new FormControl('', { nonNullable: true, validators: [productPrice] }),
    categoryId: new FormControl('', { nonNullable: true, validators: [control => this.categoryAllowed(control.value) ? null : { category: true }] }),
    active: new FormControl(true, { nonNullable: true }),
    available: new FormControl(true, { nonNullable: true }),
    featured: new FormControl(false, { nonNullable: true }),
  });
  readonly preview = toSignal(this.form.controls.image.valueChanges, { initialValue: this.form.controls.image.value });
  readonly hasAccess = computed(() => this.auth.role() === 'ADMIN_ROLE' && this.auth.authenticationGeneration() === this.ownerGeneration && !this.blocked());
  readonly busy = computed(() => this.saving() || this.editLoading() || this.checkingPermissions());
  readonly canChooseAction = computed(() => this.hasAccess() && !this.busy() && this.editor() === 'none' && !this.confirmation() && !this.uncertain());
  readonly loadedCount = computed(() => this.products().length);

  constructor() {
    this.listRequests.pipe(
      switchMap(request => request ? this.service.getAdminProducts(request.filters).pipe(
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
            this.products.set(result.products);
            if (this.uncertain()) {
              this.uncertain.set(false);
              this.writeError.set('Listado comprobado. Revisa el resultado antes de repetir la operación.');
            }
          }
        }),
      ) : EMPTY),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();

    this.categoryRequests.pipe(
      switchMap(request => request ? this.categoryService.getAdminCategories().pipe(
        tap(result => {
          if (this.sameSession(request.snapshot) && request.epoch === this.categoryEpoch && this.hasAccess()) {
            this.categories.set(result.categories);
            this.categoriesReady.set(true);
            this.form.controls.categoryId.updateValueAndValidity();
          }
        }),
        catchError((error: unknown) => {
          if (this.sameSession(request.snapshot) && request.epoch === this.categoryEpoch && !this.authorizationError(error, request.snapshot)) {
            this.categoriesError.set('No fue posible comprobar las categorías. Actualízalas antes de guardar o reactivar productos.');
          }
          return EMPTY;
        }),
        finalize(() => { if (request.epoch === this.categoryEpoch) { this.categoriesLoading.set(false); this.form.controls.categoryId.updateValueAndValidity(); } }),
      ) : EMPTY), takeUntilDestroyed(this.destroyRef),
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
              queryParams: { returnUrl: '/admin/productos' }, replaceUrl: true,
            });
          }
        });
      }
    });
    this.destroyRef.onDestroy(() => this.retire());
    this.refresh();
    this.refreshCategories();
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
    this.products.set([]);
    ++this.categoryEpoch;
    this.categoryRequests.next(null);
    this.categories.set([]);
    this.categoriesReady.set(false);
    this.categoriesLoading.set(false);
    this.clearEditor();
    this.confirmation.set(null);
  }

  refresh(): void {
    const snapshot = this.snapshot();
    if (!snapshot || this.saving()) return;
    this.loadList(snapshot);
  }

  private loadList(snapshot: Snapshot): void {
    const request = { snapshot, epoch: ++this.listEpoch, filters: this.currentFilters() };
    this.products.set([]);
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
    if (!this.canChooseAction() || !this.snapshot() || !this.categoriesReady() || this.categoriesLoading() || !this.activeCategories().length) return;
    this.clearEditor();
    this.feedback.set('');
    this.editor.set('create');
    this.focus('#product-name');
  }

  edit(product: Product): void {
    const snapshot = this.snapshot();
    if (!snapshot || !this.canChooseAction()) return;
    this.editLoading.set(true);
    this.writeError.set('');
    this.feedback.set('');
    this.service.getAdminProductById(product.id).pipe(
      finalize(() => this.editLoading.set(false)), takeUntil(this.stop), takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: result => {
        if (!this.sameSession(snapshot) || !this.hasAccess()) return;
        const current = result.product;
        this.editingCategoryId.set(current.categoryId);
        this.editor.set('edit');
        this.form.reset({ name: current.name, description: current.description, price: String(current.price), image: current.image, categoryId: current.categoryId, active: current.active, available: current.available, featured: current.featured });
        this.editingId.set(current.id);
        this.editor.set('edit');
        this.focus('#product-name');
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
    if (!this.uncertain()) this.writeError.set('');
    // La incertidumbre se resuelve únicamente al comprobar un listado válido.
  }

  private clearEditor(): void {
    this.editor.set('none');
    this.editingId.set(null);
    this.editingCategoryId.set(null);
    this.form.reset({ name: '', description: '', image: PRODUCT_IMAGE_OPTIONS[0].value, price: '', categoryId: '', active: true, available: true, featured: false });
  }

  fieldInvalid(name: 'name' | 'description' | 'price' | 'image' | 'categoryId'): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  save(): void {
    if (!this.snapshot() || this.busy() || this.editor() === 'none' || this.uncertain()) return;
    if (!this.categoriesReady() || this.categoriesLoading()) { this.writeError.set('Comprueba las categorías antes de guardar.'); return; }
    this.form.controls.categoryId.updateValueAndValidity();
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.writeError.set('Revisa los campos indicados. No se enviaron cambios.');
      this.focus('#product-' + (['name', 'description', 'price', 'categoryId', 'image'] as const).find(name => this.form.controls[name].invalid));
      return;
    }
    const raw = this.form.getRawValue();
    const price = parseProductPrice(raw.price);
    if (price === null) return;
    const body = { ...raw, price };
    const id = this.editingId();
    this.mutate(id ? this.service.updateProduct(id, body) : this.service.createProduct(body),
      id ? 'Producto actualizado correctamente.' : 'Producto creado correctamente.');
  }

  askDeactivate(product: Product): void {
    if (!this.canChooseAction()) return;
    this.confirmation.set(product);
    this.writeError.set('');
    this.focus('.confirm-deactivate');
  }

  confirmDeactivate(): void {
    const product = this.confirmation();
    if (!product || !this.snapshot() || this.busy() || this.uncertain()) return;
    this.mutate(this.service.deactivateProduct(product.id), 'Producto desactivado correctamente.');
  }

  reactivate(product: Product): void {
    if (!this.canChooseAction()) return;
    if (!this.canUpdateReference(product)) return;
    this.mutate(this.service.reactivateProduct(product.id), 'Producto reactivado correctamente.');
  }

  private mutate(operation: Observable<ProductMutationResponse>, success: string): void {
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
          this.checkingPermissions.set(false);
          this.blocked.set(false);
          this.permissionError.set('');
          this.refresh();
          this.refreshCategories();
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


  private currentFilters(): ProductFilters {
    return { ...(this.categoryFilter() ? { category: this.categoryFilter() } : {}),
      ...(this.filter() !== 'all' ? { active: this.filter() === 'active' } : {}),
      ...(this.availabilityFilter() !== 'all' ? { available: this.availabilityFilter() === 'active' } : {}) };
  }

  selectCategory(value: string): void {
    if (this.busy() || !this.hasAccess() || (value && !/^[a-f\d]{24}$/i.test(value))) return;
    this.categoryFilter.set(value);
    this.refresh();
  }

  selectAvailability(value: string): void {
    if (this.busy() || !this.hasAccess() || !['all', 'active', 'inactive'].includes(value)) return;
    this.availabilityFilter.set(value as Filter);
    this.refresh();
  }

  refreshCategories(): void {
    const snapshot = this.snapshot();
    if (!snapshot || this.busy()) return;
    const epoch = ++this.categoryEpoch;
    this.categoriesReady.set(false);
    this.categories.set([]);
    this.categoriesError.set('');
    this.categoriesLoading.set(true);
    this.form.controls.categoryId.updateValueAndValidity();
    this.categoryRequests.next({ snapshot, epoch });
  }

  categoryFor(id: string): Category | undefined {
    return this.categoriesReady() ? this.categories().find(category => category.id.toLowerCase() === id.toLowerCase()) : undefined;
  }

  categoryLabel(product: Product): string {
    if (!this.categoriesReady()) return 'Categoría sin comprobar';
    const category = this.categoryFor(product.categoryId);
    return category ? category.name + (category.active ? '' : ' (inactiva)') : 'Referencia de categoría inexistente';
  }

  categoryAllowed(id: unknown): boolean {
    if (typeof id !== 'string' || !this.categoriesReady() || this.categoriesLoading()) return false;
    const category = this.categoryFor(id);
    return !!category && (category.active || (this.editor() === 'edit' && id.toLowerCase() === this.editingCategoryId()?.toLowerCase()));
  }

  private canUpdateReference(product: Product): boolean {
    if (!this.categoriesReady() || this.categoriesLoading()) {
      this.writeError.set('Comprueba las categorías antes de modificar este producto.'); return false;
    }
    if (!this.categoryFor(product.categoryId)) {
      this.writeError.set('La categoría referenciada no existe. Usa Editar para corregir su asignación antes de guardar o reactivar.'); return false;
    }
    return true;
  }

  toggleAvailability(product: Product): void {
    if (!this.canChooseAction() || !this.canUpdateReference(product)) return;
    this.mutate(this.service.updateProduct(product.id, { available: !product.available }), 'Disponibilidad actualizada correctamente.');
  }

  private focus(selector: string): void {
    afterNextRender(() => this.element.nativeElement.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }

  private errorMessage(error: unknown): string {
    const status = error instanceof HttpErrorResponse ? error.status : undefined;
    switch (status) {
      case 400: return 'Revisa los datos, el precio, los filtros y la categoría asignada. Puedes actualizar las categorías.';
      case 404: return 'El producto ya no existe. Comprueba nuevamente el listado.';
      case 409: return 'La categoría dejó de estar activa o el producto cambió durante la operación. Actualiza las categorías y consulta nuevamente el producto; tu borrador se conserva.';
      case 413: return 'La solicitud es demasiado grande. Reduce los datos enviados.';
      case 0: return 'No fue posible comunicarse con el servidor.';
      case 503: return 'El servicio está temporalmente no disponible.';
      default: return 'No fue posible obtener una respuesta válida. Inténtalo nuevamente.';
    }
  }
}
