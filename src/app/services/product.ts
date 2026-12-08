import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, concat, defer, EMPTY, finalize, forkJoin, merge, mergeMap, Observable, of, shareReplay, Subject, switchMap, takeUntil, throwError } from 'rxjs';
import { CatalogSnapshot, CatalogState, Product, ProductDetailState } from '../interfaces/product.interface';
import { ProductApiService } from './product-api.service';
import { CategoryService } from './category.service';

interface CatalogOperation { epoch: number; cancel: Subject<void>; result: Observable<CatalogSnapshot>; }
interface DetailOperation { epoch: number; cancel: Subject<void>; result: Observable<ProductDetailState>; }
class UnknownPublicCategory extends Error {}
const validId = (value: string) => /^[a-f\d]{24}$/i.test(value);
const legacyIds = ['pizza-pepperoni', 'pasta-casa', 'hamburguesa-clasica'];

@Injectable({ providedIn: 'root' })
export class ProductService {
  private readonly api = inject(ProductApiService);
  private readonly categoryApi = inject(CategoryService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly stateValue = signal<CatalogState>({ snapshot: null, phase: 'idle', error: '', unverified: [], checking: [] });
  readonly state = this.stateValue.asReadonly();
  private readonly history = signal<ReadonlyMap<string, Readonly<{ name: string; image: string }>>>(new Map());
  private readonly catalogChanges = new Subject<void>();
  private readonly details = new Map<string, DetailOperation>();
  private pending: CatalogOperation | null = null;
  private epoch = 0;
  readonly categories = computed(() => this.state().snapshot?.categories ?? []);
  readonly products = computed(() => this.state().snapshot?.products ?? []);
  readonly featuredProducts = computed(() => this.products().filter(product => product.featured));
  readonly confirmedAt = computed(() => this.state().snapshot?.confirmedAt ?? null);
  readonly loading = computed(() => this.state().phase === 'loading');
  readonly updating = computed(() => this.state().phase === 'refreshing' || this.state().checking.length > 0);
  readonly verified = computed(() => this.state().phase === 'ready' && this.state().unverified.length === 0);
  readonly error = computed(() => this.state().error || (this.state().unverified.length && !this.state().checking.length
    ? 'No fue posible verificar un producto. Actualiza el catálogo antes de utilizar sus precios.' : ''));
  readonly hasSnapshot = computed(() => this.state().snapshot !== null);

  // No cargar desde el constructor: Header y AuthService también utilizan este estado.
  constructor() {
    this.destroyRef.onDestroy(() => {
      this.epoch++;
      this.pending?.cancel.next();
      this.cancelDetails();
      this.catalogChanges.complete();
    });
  }

  getProductById(id: string): Product | undefined {
    return typeof id === 'string' && validId(id) ? this.products().find(product => product.id.toLowerCase() === id.toLowerCase()) : undefined;
  }

  getCategoryById(id: string) { return typeof id === 'string' && validId(id) ? this.categories().find(category => category.id.toLowerCase() === id.toLowerCase()) : undefined; }
  getHistoricalProduct(id: string) { return this.history().get(id.toLowerCase()); }

  private remember(products: readonly Product[]): void {
    const history = new Map(this.history());
    for (const product of products) history.set(product.id.toLowerCase(), Object.freeze({ name: product.name, image: product.image }));
    this.history.set(history);
  }

  private notify(): void {
    const epoch = this.epoch;
    // Evitar reentradas al asegurar el catálogo dentro de switchMap del detalle.
    queueMicrotask(() => { if (!this.destroyRef.destroyed && epoch === this.epoch && (this.pending?.epoch === epoch || this.state().phase === 'invalidated')) this.catalogChanges.next(); });
  }

  private cancelDetails(): void {
    const pending = [...this.details.values()];
    this.details.clear();
    for (const operation of pending) operation.cancel.next();
  }

  invalidate(uncertain = false): void {
    ++this.epoch;
    const pending = this.pending;
    this.pending = null;
    this.cancelDetails();
    pending?.cancel.next();
    this.stateValue.update(state => ({ ...state, phase: 'invalidated', checking: [], unverified: [],
      error: uncertain ? 'Una escritura administrativa no pudo confirmarse. Comprueba nuevamente el catálogo.' : '' }));
    this.notify();
  }

  ensureLoaded(): Observable<CatalogSnapshot> {
    return defer(() => this.pending?.result ?? (this.verified() && this.state().snapshot
      ? of(this.state().snapshot!) : this.refresh()));
  }

  refresh(): Observable<CatalogSnapshot> {
    return defer(() => {
      if (this.pending) return this.pending.result;
      const epoch = ++this.epoch;
      this.cancelDetails();
      this.stateValue.update(state => ({ ...state, phase: state.snapshot ? 'refreshing' : 'loading', error: '', checking: [], unverified: [] }));
      const owner: CatalogOperation = { epoch, cancel: new Subject<void>(), result: EMPTY };
      owner.result = forkJoin({ categories: this.categoryApi.getCategories(), products: this.api.getProducts() }).pipe(
        mergeMap(result => {
          if (epoch !== this.epoch) return EMPTY;
          const ids = new Set(result.categories.categories.map(category => category.id.toLowerCase()));
          if (result.products.products.some(product => !ids.has(product.categoryId.toLowerCase()))) {
            return throwError(() => new HttpErrorResponse({ status: 502, statusText: 'Relaciones públicas incoherentes' }));
          }
          // Dos consultas independientes, no una transacción de MongoDB. Publicar juntas.
          const snapshot: CatalogSnapshot = Object.freeze({ categories: result.categories.categories,
            products: result.products.products, confirmedAt: Date.now() });
          this.remember(snapshot.products);
          this.stateValue.set({ snapshot, phase: 'ready', error: '', checking: [], unverified: [] });
          return of(snapshot);
        }),
        catchError((error: unknown) => {
          if (epoch === this.epoch) this.stateValue.update(state => ({ ...state, phase: 'error', error: 'No fue posible verificar el catálogo. La información anterior puede estar desactualizada.' }));
          return throwError(() => error);
        }),
        takeUntil(owner.cancel), takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          if (this.pending !== owner) return;
          this.pending = null;
          if (['loading', 'refreshing'].includes(this.state().phase)) this.stateValue.update(state => ({ ...state, phase: 'error', error: 'La actualización no pudo completarse. Comprueba el catálogo nuevamente.' }));
        }),
        // El servicio mantiene la lectura compartida hasta terminar; invalidate cancela explícitamente.
        shareReplay({ bufferSize: 1, refCount: false }),
      );
      this.pending = owner;
      this.notify();
      return owner.result;
    });
  }

  loadProductDetail(rawId: string): Observable<ProductDetailState> {
    if (legacyIds.includes(rawId)) return of({ status: 'legacy' });
    if (!validId(rawId)) return of({ status: 'invalid' });
    const id = rawId.toLowerCase();
    return defer(() => {
      let relationRecoveryUsed = false;
      return merge(of(undefined), this.catalogChanges).pipe(switchMap(() => concat(
        of<ProductDetailState>({ status: 'loading' }),
        defer(() => this.pending?.result ?? (this.state().snapshot && this.state().phase === 'ready' && this.state().unverified.every(value => value === id)
          ? of(this.state().snapshot!) : this.ensureLoaded())).pipe(
          switchMap(() => this.readDetail(id)),
          catchError((error: unknown): Observable<ProductDetailState> => {
            if (error instanceof UnknownPublicCategory && !relationRecoveryUsed) {
              relationRecoveryUsed = true;
              return this.refresh().pipe(switchMap(() => this.readDetail(id)), catchError(() => of<ProductDetailState>({ status: 'error', message: 'No fue posible comprobar la categoría del producto. Actualiza nuevamente.' })));
            }
            return of({ status: 'error', message: 'No fue posible comprobar el producto. Actualiza nuevamente; sus datos anteriores no están verificados.' });
          }),
        ),
      )), takeUntilDestroyed(this.destroyRef));
    });
  }

  private readDetail(id: string): Observable<ProductDetailState> {
    return defer(() => {
      const key = `${this.epoch}:${id}`;
      const pending = this.details.get(key);
      if (pending) return pending.result;
      const owner: DetailOperation = { epoch: this.epoch, cancel: new Subject<void>(), result: EMPTY };
      this.stateValue.update(state => ({ ...state, unverified: [...new Set([...state.unverified, id])], checking: [...state.checking, id] }));
      owner.result = this.api.getProductById(id).pipe(
        mergeMap(result => {
          if (owner.epoch !== this.epoch || this.details.get(key) !== owner) return EMPTY;
          if (!this.getCategoryById(result.product.categoryId)) throw new UnknownPublicCategory();
          this.remember([result.product]);
          this.stateValue.update(state => ({ ...state, snapshot: state.snapshot ? Object.freeze({ ...state.snapshot,
            products: Object.freeze(state.snapshot.products.some(product => product.id.toLowerCase() === id)
              ? state.snapshot.products.map(product => product.id.toLowerCase() === id ? result.product : product)
              : [...state.snapshot.products, result.product]) }) : null,
            unverified: state.unverified.filter(value => value !== id) }));
          return of<ProductDetailState>({ status: 'ready' });
        }),
        catchError((error: unknown) => {
          if (owner.epoch !== this.epoch) return EMPTY;
          if (error instanceof HttpErrorResponse && error.status === 404) {
            this.stateValue.update(state => ({ ...state, snapshot: state.snapshot ? Object.freeze({ ...state.snapshot,
              products: Object.freeze(state.snapshot.products.filter(product => product.id.toLowerCase() !== id)) }) : null,
              unverified: state.unverified.filter(value => value !== id) }));
            return of<ProductDetailState>({ status: 'not-found' });
          }
          return throwError(() => error);
        }),
        takeUntil(owner.cancel), takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          if (this.details.get(key) !== owner) return;
          this.details.delete(key);
          this.stateValue.update(state => ({ ...state, checking: state.checking.filter(value => value !== id) }));
        }),
        shareReplay({ bufferSize: 1, refCount: true }),
      );
      this.details.set(key, owner);
      return owner.result;
    });
  }
}
