import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';
import { AuthService } from '../../services/auth.service';

@Component({
  standalone: true,
  imports: [],
  selector: 'app-profile-page',
  styleUrl: './profile-page.css',
  templateUrl: './profile-page.html',
})
export class ProfilePage {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly accountType = computed(() => this.auth.role() === 'ADMIN_ROLE' ? 'Administrador' : 'Cliente');
  private redirecting = false;

  constructor() {
    effect(() => {
      const user = this.auth.user();
      const navigation = this.router.currentNavigation();
      
      // Una salida iniciada, incluido logout a Home, tiene prioridad.
      if (!user && !navigation && !this.redirecting) {
        this.redirecting = true;
        void this.router.navigate(['/login'], {
          queryParams: { returnUrl: '/mi-cuenta' }, replaceUrl: true,
        });
      }
    });
    this.refresh();
  }

  refresh(): void {
    if (this.loading()) return;
    
    const session = this.auth.authenticationSnapshot();
    
    if (!session) return;
    this.loading.set(true);
    this.error.set('');
    this.auth.getMe().pipe(
      finalize(() => this.loading.set(false)),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      error: (error: unknown) => {
        if (!this.auth.isCurrent(session.generation)) return;
        const status = error instanceof HttpErrorResponse ? error.status : undefined;
        this.error.set(status === 503 ? 'El servicio está temporalmente indisponible. Inténtalo más tarde.' :
          status === 0 ? 'No fue posible comunicarse con el servidor. Revisa tu conexión.' :
          'No se pudo actualizar la información de tu cuenta. Inténtalo más tarde.');
      },
    });
  }
}
