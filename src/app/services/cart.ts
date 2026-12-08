import { computed, inject, Injectable, Injector, signal, type Signal } from '@angular/core';
import { CartItem, CartLine } from '../interfaces/cart-item.interface';
import { ProductService } from './product';
import { AuthService } from './auth.service';
import { productPriceToCents, safeMoneyCents, selectionCents } from '../validators/product.validators';

@Injectable({ providedIn: 'root' })
export class CartService {
  readonly catalog = inject(ProductService);
  private readonly injector = inject(Injector);
  private readonly selectedItems = signal<readonly CartItem[]>([]);
  readonly items: Signal<readonly CartItem[]> = this.selectedItems.asReadonly();
  // Se evalúa después de construir los servicios; no crear AuthService en el constructor.
  readonly canPurchase = computed(() => {
    const auth = this.injector.get(AuthService);
    return !auth.isAuthenticated() || auth.role() === 'CLIENT_ROLE';
  });

  // Los datos del producto se consultan, no se copian al estado del carrito.
  readonly lines = computed<readonly CartLine[]>(() => this.items().map(item => {
    const product = this.catalog.getProductById(item.productId);
    const verified = this.catalog.verified();
    const unitPriceCents = verified && product ? productPriceToCents(product.price) : null;
    const amount = product ? selectionCents(product.price, item.quantity) : null;
    const issue = !verified ? 'pending' : !product ? 'missing' : !product.available ? 'unavailable' : amount === null ? 'money' : null;
    return { ...item, product, display: product ?? this.catalog.getHistoricalProduct(item.productId), issue,
      unitPriceCents, lineSubtotalCents: issue === null ? amount : null };
  }));
  readonly issueCount = computed(() => this.lines().filter(line => line.issue !== null).length);
  readonly subtotalCents = computed(() => this.valueFor(this.items()));
  readonly subtotal = computed(() => { const cents = this.subtotalCents(); return cents === null ? null : cents / 100; });
  readonly canContinue = computed(() => this.canPurchase() && this.items().length > 0 &&
    this.catalog.verified() && this.issueCount() === 0 && (this.subtotalCents() ?? 0) > 0);
  // Incluye todas las unidades seleccionadas, también las que tienen incidencias.
  readonly totalQuantity = computed(() => {
    const count = this.countFor(this.items());
    if (count === null) throw new Error('El estado interno del carrito contiene cantidades no seguras.');
    return count;
  });

  private countFor(items: readonly CartItem[]): number | null {
    if (items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity < 1)) return null;
    const count = items.reduce((total, item) => total + BigInt(item.quantity), 0n);
    return count <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(count) : null;
  }

  private valueFor(items: readonly CartItem[]): number | null {
    if (!items.length) return 0;
    if (!this.catalog.verified()) return null;
    const amounts: number[] = [];
    for (const item of items) {
      const product = this.catalog.getProductById(item.productId);
      if (!product?.available) continue;
      const amount = selectionCents(product.price, item.quantity);
      if (amount === null) return null;
      amounts.push(amount);
    }
    return safeMoneyCents(amounts.reduce((total, amount) => total + BigInt(amount), 0n));
  }

  private nextItems(productId: string, quantity: number): readonly CartItem[] | null {
    if (!this.catalog.verified() || this.subtotalCents() === null || !Number.isSafeInteger(quantity) || quantity < 1) return null;
    const product = this.catalog.getProductById(productId);
    if (!product?.available) return null;
    const existing = this.items().find(item => item.productId === product.id);
    const nextQuantity = BigInt(existing?.quantity ?? 0) + BigInt(quantity);
    if (nextQuantity > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const next = existing ? this.items().map(item => item === existing ? { ...item, quantity: Number(nextQuantity) } : item)
      : [...this.items(), { productId: product.id, quantity }];
    return this.countFor(next) !== null && this.valueFor(next) !== null ? next : null;
  }

  canIncrease(productId: string): boolean { return this.canPurchase() && this.nextItems(productId, 1) !== null; }

  addProduct(productId: string, quantity = 1): boolean {
    // AuthService ya utiliza CartService. Resolverlo solo al ejecutar la acción rompe el ciclo.
    const auth = this.injector.get(AuthService);
    const snapshot = auth.authenticationSnapshot();
    if (snapshot ? snapshot.user.role !== 'CLIENT_ROLE' : auth.isAuthenticated()) return false;
    const next = this.nextItems(productId, quantity);
    if (!next) return false;
    this.selectedItems.update(() => Object.freeze(next.map(item => Object.freeze(item))));
    return true;
  }

  increaseQuantity(productId: string): boolean {
    return this.items().some(item => item.productId === productId) && this.addProduct(productId);
  }

  decreaseQuantity(productId: string): boolean {
    const existing = this.items().find(item => item.productId === productId);
    if (!existing || existing.quantity <= 1) return false;
    this.selectedItems.update(items => items.map(item => item === existing ? Object.freeze({ ...item, quantity: item.quantity - 1 }) : item));
    return true;
  }

  removeProduct(productId: string): void { this.selectedItems.update(items => items.filter(item => item.productId !== productId)); }
  clear(): void { this.selectedItems.update(() => []); }
  refreshProducts() { return this.catalog.refresh(); }
}
