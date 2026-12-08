import localeEsMx from '@angular/common/locales/es-MX';
import { CurrencyPipe, registerLocaleData } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { distinctUntilChanged, map, merge, of, Subject, switchMap, tap } from 'rxjs';
import { ProductDetailState } from '../../interfaces/product.interface';
import { ProductService } from '../../services/product';
import { CartService } from '../../services/cart';
import { AuthService } from '../../services/auth.service';
import { selectionCents } from '../../validators/product.validators';

registerLocaleData(localeEsMx);

@Component({
  standalone: true,
  imports: [RouterLink, CurrencyPipe],
  selector: 'app-product-detail-page',
  styleUrl: './product-detail-page.css',
  templateUrl: './product-detail-page.html',
})
export class ProductDetailPage {
  private readonly route = inject(ActivatedRoute);
  readonly catalog = inject(ProductService);
  readonly auth = inject(AuthService);
  readonly cart = inject(CartService);
  private readonly retry = new Subject<void>();
  readonly detail = signal<ProductDetailState>({ status: 'loading' });
  readonly quantity = signal(1);
  readonly feedback = signal('');
  readonly productId = signal<string | null>(null);
  readonly product = computed(() => this.catalog.getProductById(this.productId() ?? ''));
  readonly category = computed(() => this.catalog.getCategoryById(this.product()?.categoryId ?? ''));
  readonly subtotalCents = computed(() => this.amountFor(this.quantity()));
  readonly canAdd = computed(() => this.cart.canPurchase() && this.catalog.verified() && this.detail().status === 'ready' && !!this.product()?.available && this.subtotalCents() !== null);
  readonly canIncrease = computed(() => this.canAdd() && this.amountFor(this.quantity() + 1) !== null);
  readonly stateMessage = computed(() => {
    switch (this.detail().status) {
      case 'loading': return 'Comprobando el producto. Los datos anteriores están pendientes de verificación.';
      case 'legacy': return 'Este enlace corresponde al catálogo anterior. Selecciona un producto del menú actual.';
      case 'invalid': return 'El identificador del producto no es válido.';
      case 'not-found': return 'El producto no existe o no está disponible en el catálogo público.';
      case 'error': return this.detail().message ?? 'No fue posible comprobar el producto.';
      default: return '';
    }
  });

  constructor() {
    // También responde cuando Angular reutiliza esta página con otro :id.
    this.route.paramMap.pipe(
      map(params => params.get('id') ?? ''), distinctUntilChanged(),
      tap(id => { this.productId.set(id.toLowerCase()); this.quantity.set(1); this.feedback.set(''); }),
      switchMap(id => merge(of(undefined), this.retry).pipe(switchMap(() => this.catalog.loadProductDetail(id)))),
      takeUntilDestroyed(),
    ).subscribe(state => this.detail.set(state));
    let previous: { id: string; price: number } | undefined;
    effect(() => {
      const product = this.product();
      if (this.detail().status !== 'ready' || !product) return;
      if (previous?.id === product.id && previous.price !== product.price) this.feedback.set('El precio cambió. Revisa el subtotal actualizado antes de agregar.');
      previous = { id: product.id, price: product.price };
    });
  }

  refresh(): void { this.retry.next(); }
  private amountFor(quantity: number): number | null {
    const product = this.product();
    return product && this.catalog.verified() && this.detail().status === 'ready' ? selectionCents(product.price, quantity) : null;
  }
  increaseQuantity(): void { if (this.canIncrease()) { this.quantity.update(quantity => quantity + 1); this.feedback.set(''); } }
  decreaseQuantity(): void { if (this.quantity() > 1) { this.quantity.update(quantity => quantity - 1); this.feedback.set(''); } }

  addToCart(): void {
    this.auth.authenticationSnapshot();
    if (!this.cart.canPurchase()) return;
    const product = this.product();
    if (!this.canAdd() || !product || !this.cart.addProduct(product.id, this.quantity())) {
      this.feedback.set('No se pudo agregar el producto. Comprueba su disponibilidad, el catálogo y la cantidad seleccionada.'); return;
    }
    this.feedback.set(`Producto agregado al carrito. Total en el carrito: ${this.cart.totalQuantity()} unidades.`);
  }
}
