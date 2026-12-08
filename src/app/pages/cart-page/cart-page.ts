import localeEsMx from '@angular/common/locales/es-MX';
import { CurrencyPipe, registerLocaleData } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, EMPTY } from 'rxjs';
import { CartService } from '../../services/cart';
import { AuthService } from '../../services/auth.service';

registerLocaleData(localeEsMx);

@Component({
  selector: 'app-cart-page', standalone: true, imports: [RouterLink, CurrencyPipe],
  templateUrl: './cart-page.html', styleUrl: './cart-page.css',
})
export class CartPage {
  readonly cart = inject(CartService);
  readonly catalog = this.cart.catalog;
  readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly tooManyLines = computed(() => this.cart.items().length > 100);
  readonly canContinue = computed(() => this.cart.canContinue() && !this.tooManyLines());
  get checkoutUnavailable(): boolean {
    const values = this.route.snapshot.queryParamMap.getAll('checkoutUnavailable');
    return values.length === 1 && values[0] === '1';
  }
  constructor() {
    if (this.cart.canPurchase()) this.refresh();
    // canActivate comprueba la entrada; este efecto cubre un cambio de rol con la página abierta.
    effect(() => {
      if (!this.cart.canPurchase()) untracked(() => {
        if (!this.router.currentNavigation()) void this.router.navigateByUrl('/home', { replaceUrl: true });
      });
    });
  }
  continueOrder(): void {
    const snapshot = this.auth.authenticationSnapshot();
    if (!this.canContinue()) return;
    if (snapshot?.user.role === 'CLIENT_ROLE') void this.router.navigateByUrl('/checkout');
    else if (!snapshot) void this.router.navigate(['/login'], { queryParams: { returnUrl: '/checkout' } });
  }
  refresh(): void { this.cart.refreshProducts().pipe(catchError(() => EMPTY), takeUntilDestroyed(this.destroyRef)).subscribe(); }
}
