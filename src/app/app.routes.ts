import { inject } from '@angular/core';
import { Router, Routes, type CanActivateFn } from '@angular/router';
import { AuthService } from './services/auth.service';
import { CartPage } from './pages/cart-page/cart-page';
import { HomePage } from './pages/home-page/home-page';
import { LoginPage } from './pages/login-page/login-page';
import { MenuPage } from './pages/menu-page/menu-page';
import { NotFoundPage } from './pages/not-found-page/not-found-page';
import { ProductDetailPage } from './pages/product-detail-page/product-detail-page';
import { RegisterPage } from './pages/register-page/register-page';
import { ProfilePage } from './pages/profile-page/profile-page';
import { authGuard } from './guards/auth-guard';
import { adminGuard } from './guards/admin-guard';
import { AdminCategoriesPage } from './pages/admin-categories-page/admin-categories-page';

import { AdminProductsPage } from './pages/admin-products-page/admin-products-page';
import { AdminUsersPage } from './pages/admin-users-page/admin-users-page';
import { AdminCouponsPage } from './pages/admin-coupons-page/admin-coupons-page';
import { CheckoutPage } from './pages/checkout-page/checkout-page';
import { clientGuard } from './guards/client-guard';
import { OrdersPage } from './pages/orders-page/orders-page';

// El carrito es público; las cuentas administrativas regresan al catálogo.
const cartAccess: CanActivateFn = () => {
    const auth = inject(AuthService);
    const snapshot = auth.authenticationSnapshot();
    return (snapshot ? snapshot.user.role === 'CLIENT_ROLE' : !auth.isAuthenticated())
        || inject(Router).createUrlTree(['/home']);
};

export const routes: Routes = [
    { path: '', redirectTo: 'home', pathMatch: 'full' },
    { path: 'home', component: HomePage },
    { path: 'menu', component: MenuPage },
    { path: 'producto/:id', component: ProductDetailPage },
    { path: 'carrito', component: CartPage, canActivate: [cartAccess] },
    { path: 'checkout', component: CheckoutPage, canActivate: [clientGuard] },
    { path: 'mis-pedidos', component: OrdersPage, canActivate: [clientGuard], data: { clientDestination: 'orders' } },
    { path: 'login', component: LoginPage },
    { path: 'register', component: RegisterPage },
    { path: 'mi-cuenta', component: ProfilePage, canActivate: [authGuard] },
    { path: 'admin/categorias', component: AdminCategoriesPage, canActivate: [adminGuard] },
    { path: 'admin/productos', component: AdminProductsPage, canActivate: [adminGuard] },
    { path: 'admin/usuarios', component: AdminUsersPage, canActivate: [adminGuard] },
    { path: 'admin/cupones', component: AdminCouponsPage, canActivate: [adminGuard] },
    { path: '**', component: NotFoundPage }
];
