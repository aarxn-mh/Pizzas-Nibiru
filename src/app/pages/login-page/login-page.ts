import { afterNextRender, Component, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { catchError, EMPTY, finalize, map, of, switchMap } from 'rxjs';
import { AuthService, authErrorMessage } from '../../services/auth.service';
import { normalizedEmail, trimmedRequired, unicodeLength } from '../../validators/auth.validators';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  selector: 'app-login-page',
  styleUrl: './login-page.css',
  templateUrl: './login-page.html',
})

export class LoginPage {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  readonly submitting = signal(false);
  readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [trimmedRequired, normalizedEmail] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required, unicodeLength(1, 128)] }),
  });
  readonly feedback = signal('');
  get returnUrl(): string | null {
    const values = this.route.snapshot.queryParamMap.getAll('returnUrl');
    return values.length === 1 && ['/mi-cuenta', '/carrito', '/admin/categorias', '/admin/productos', '/admin/usuarios', '/admin/cupones', '/checkout', '/mis-pedidos'].includes(values[0]!) ? values[0]! : null;
  }
  get returnQuery(): { returnUrl: string } | null { const value = this.returnUrl; return value ? { returnUrl: value } : null; }

  constructor() {
    const window = this.element.nativeElement.ownerDocument.defaultView;
    if (this.router.currentNavigation()?.extras.state?.['credentialsChanged'] === true || window?.history.state?.credentialsChanged === true) {
      this.feedback.set('Credenciales actualizadas correctamente. Inicia sesión nuevamente.');
      // Consumir solo la bandera inocua; conservar URL, retorno y estado de Router.
      afterNextRender(() => {
        const state = window?.history.state;
        if (state?.credentialsChanged === true) {
          const { credentialsChanged: _confirmation, ...remaining } = state;
          window?.history.replaceState(remaining, '');
        }
      });

    } else if (this.router.currentNavigation()?.extras.state?.['registrationSuccess'] === true ||
        this.element.nativeElement.ownerDocument.defaultView?.history.state?.registrationSuccess === true) {
      this.feedback.set('Cuenta creada correctamente. Ya puedes iniciar sesión.');
    }
    
    // Un resultado anterior deja de aplicar cuando se editan los datos.
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.feedback.set(''));
  }

  showError(name: keyof typeof this.form.controls): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  onSubmit(): void {
    if (this.submitting()) return;
    this.form.markAllAsTouched();

    if (this.form.invalid) {
      this.feedback.set('Revisa los campos indicados. No se ha iniciado sesión.');
      const firstInvalid = Object.keys(this.form.controls).find(name => this.form.get(name)?.invalid);
      this.element.nativeElement.querySelector<HTMLInputElement>(`[formControlName="${firstInvalid}"]`)?.focus();
      return;
    }

    const data = this.form.getRawValue();
    this.feedback.set('');
    this.submitting.set(true);
    this.form.disable({ emitEvent: false });
    this.auth.login(data).pipe(
      switchMap(() => {
        const snapshot = this.auth.authenticationSnapshot();
        if (!snapshot) return EMPTY;

        return this.auth.getMe().pipe(
          catchError((error: unknown) => {
            
            if (error instanceof HttpErrorResponse && error.status === 401) {
              if (this.auth.authenticationSnapshot()) return EMPTY;
              this.feedback.set('La sesión no pudo confirmarse. Vuelve a iniciar sesión.');
              return EMPTY;
            }

            if (!this.auth.isCurrent(snapshot.generation)) return EMPTY;
            this.auth.reportProfileUnavailable(snapshot.generation);
            return of(null);
          }),

          map(() => snapshot.generation),
        );
      }),

      finalize(() => { this.submitting.set(false); this.form.enable({ emitEvent: false }); }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: generation => {
        if (this.auth.isCurrent(generation)) {
          this.form.controls.password.reset('', { emitEvent: false });
          // Una lista cerrada y un único valor evitan destinos externos o ambiguos.
          const destination = this.returnUrl ?? '/home';
          void this.router.navigateByUrl(['/carrito', '/checkout', '/mis-pedidos'].includes(destination) && this.auth.role() !== 'CLIENT_ROLE' ? '/home' : destination);
        }
      },
      error: (error: unknown) => this.feedback.set(authErrorMessage(error)),
    });
  }
}
