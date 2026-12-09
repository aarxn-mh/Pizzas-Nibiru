import { Component, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { AuthService, authErrorMessage } from '../../services/auth.service';
import { normalizedEmail, passwordsMatch, trimmedRequired, unicodeLength } from '../../validators/auth.validators';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  selector: 'app-register-page',
  styleUrl: './register-page.css',
  templateUrl: './register-page.html',
})

export class RegisterPage {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  readonly submitting = signal(false);
  readonly form = new FormGroup({
    firstName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    lastName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    email: new FormControl('', { nonNullable: true, validators: [trimmedRequired, normalizedEmail] }),
    phone: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required, unicodeLength(8, 20)] }),
    confirmPassword: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  }, { validators: passwordsMatch });
  readonly feedback = signal('');
  
  get returnQuery(): { returnUrl: string } | null {
    const values = this.route.snapshot.queryParamMap.getAll('returnUrl');
    return values.length === 1 && ['/mi-cuenta', '/carrito', '/admin/categorias', '/admin/productos', '/admin/usuarios', '/admin/cupones', '/checkout', '/mis-pedidos'].includes(values[0]!)
      ? { returnUrl: values[0]! } : null;
  }

  constructor() {
    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.feedback.set(''));
  }

  showError(name: keyof typeof this.form.controls): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  showPasswordMismatch(): boolean {
    const confirmation = this.form.controls.confirmPassword;
    return this.form.hasError('passwordMismatch') && (confirmation.touched || confirmation.dirty);
  }

  onSubmit(): void {
    if (this.submitting()) return;
    this.form.markAllAsTouched();
    
    if (this.form.invalid) {
      this.feedback.set('Revisa los campos indicados. No se ha creado ninguna cuenta.');
      const firstInvalid = Object.keys(this.form.controls).find(name => this.form.get(name)?.invalid)
        ?? 'confirmPassword';
      this.element.nativeElement.querySelector<HTMLInputElement>(`[formControlName="${firstInvalid}"]`)?.focus();
      return;
    }
    
    const data = this.form.getRawValue();
    this.feedback.set('');
    this.submitting.set(true);
    this.form.disable({ emitEvent: false });
    this.auth.register(data).pipe(
      finalize(() => { this.submitting.set(false); this.form.enable({ emitEvent: false }); }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: () => {
        this.form.reset({}, { emitEvent: false });
        void this.router.navigate(['/login'], { queryParams: this.returnQuery, state: { registrationSuccess: true } });
      },
      error: (error: unknown) => this.feedback.set(authErrorMessage(error)),
    });
  }
}
