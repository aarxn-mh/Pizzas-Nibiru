import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, effect, ElementRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';
import { AuthService, authErrorMessage } from '../../services/auth.service';
import { matchingFields, normalizedEmail, trimmedRequired, unicodeLength } from '../../validators/auth.validators';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, RouterLink],
  selector: 'app-profile-page',
  styleUrl: './profile-page.css',
  templateUrl: './profile-page.html',
})
export class ProfilePage {
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly ordersUnavailable = computed(() => this.query().get('ordersUnavailable') === '1');
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly loading = signal(false);
  readonly mode = signal<'view' | 'personal' | 'email' | 'password'>('view');
  readonly editing = computed(() => this.mode() === 'personal');
  readonly submitting = signal(false);
  readonly feedback = signal('');
  readonly securityError = signal('');
  readonly uncertainResult = signal(false);
  readonly form = new FormGroup({
    firstName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    lastName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    phone: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
  });
  readonly emailForm = new FormGroup({
    newEmail: new FormControl('', { nonNullable: true, validators: [trimmedRequired, normalizedEmail, control =>
      control.value.trim().toLowerCase() === this.auth.user()?.email.trim().toLowerCase() ? { sameEmail: true } : null] }),
    currentPassword: new FormControl('', { nonNullable: true, validators: [Validators.required, unicodeLength(1, 128)] }),
  });
  readonly passwordForm = new FormGroup({
    currentPassword: new FormControl('', { nonNullable: true, validators: [Validators.required, unicodeLength(1, 128)] }),
    newPassword: new FormControl('', { nonNullable: true, validators: [Validators.required, unicodeLength(8, 20)] }),
    confirmPassword: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
  }, { validators: [matchingFields('newPassword', 'confirmPassword'), group => {
    const current = group.get('currentPassword')?.value, next = group.get('newPassword')?.value;
    return current && next && current === next ? { passwordUnchanged: true } : null;
  }] });
  private draftGeneration: number | undefined;
  private observedGeneration: number | undefined;
  readonly error = signal('');
  readonly accountType = computed(() => this.auth.role() === 'ADMIN_ROLE' ? 'Administrador' : 'Cliente');
  private redirecting = false;

  constructor() {
    effect(() => {
      const user = this.auth.user();
      const navigation = this.router.currentNavigation();
      if (user) {
        const snapshot = this.auth.authenticationSnapshot();
        if (snapshot) this.observedGeneration = snapshot.generation;
      }
      if (!user || (this.mode() !== 'view' && this.draftGeneration !== this.auth.authenticationSnapshot()?.generation)) {
        this.clearDraft();
        this.feedback.set('');
        this.error.set('');
      }
      
      // Una salida iniciada, incluido logout a Home, tiene prioridad.
      if (!user && !navigation && !this.redirecting) {
        this.redirecting = true;
        const reason = this.observedGeneration === undefined ? null : this.auth.consumeSessionEnd(this.observedGeneration);
        void this.router.navigate(['/login'], {
          queryParams: { returnUrl: '/mi-cuenta' }, replaceUrl: true,
          ...(reason === 'credentials-changed' ? { state: { credentialsChanged: true } } : {}),
        });
      }
    });
    this.destroyRef.onDestroy(() => this.clearDraft());
    this.refresh();
  }

  refresh(): void {
    if (this.loading() || this.mode() !== 'view' || this.submitting()) return;
    
    const session = this.auth.authenticationSnapshot();
    
    if (!session) return;
    this.loading.set(true);
    this.error.set('');
    this.feedback.set('');
    this.auth.getMe().pipe(
      finalize(() => this.loading.set(false)),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      error: (error: unknown) => {
        if (!this.auth.isCurrent(session.generation)) return;
        this.error.set(this.errorMessage(error));
      },
    });
  }

  startEditing(): void {
    if (this.loading() || this.submitting() || this.mode() !== 'view') return;
    const session = this.auth.authenticationSnapshot();
    if (!session) return;
    const { firstName, lastName, phone } = session.user;
    this.draftGeneration = session.generation;
    this.form.reset({ firstName, lastName, phone });
    this.error.set('');
    this.feedback.set('');
    this.mode.set('personal');
  }

  cancelEditing(): void {
    if (this.submitting()) return;
    this.clearDraft();
    this.error.set('');
    this.feedback.set('');
  }

  showError(name: keyof typeof this.form.controls): boolean {
    const control = this.form.controls[name];
    return control.invalid && (control.touched || control.dirty);
  }

  save(): void {
    if (!this.editing() || this.submitting() || this.loading()) return;
    const session = this.auth.authenticationSnapshot();
    if (!session || session.generation !== this.draftGeneration) { this.clearDraft(); return; }
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.error.set('Revisa los campos indicados. Los datos personales son obligatorios.');
      const first = Object.keys(this.form.controls).find(name => this.form.get(name)?.invalid);
      this.element.nativeElement.querySelector<HTMLInputElement>(`[formControlName="${first}"]`)?.focus();
      return;
    }
    const data = this.form.getRawValue();
    this.error.set('');
    this.feedback.set('');
    this.submitting.set(true);
    this.form.disable({ emitEvent: false });
    this.auth.updateMe({ firstName: data.firstName.trim(), lastName: data.lastName.trim(), phone: data.phone.trim() }).pipe(
      finalize(() => { this.submitting.set(false); this.form.enable({ emitEvent: false }); }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: () => {
        if (!this.auth.isCurrent(session.generation)) return;
        this.clearDraft();
        this.feedback.set('Información actualizada correctamente.');
      },
      
      error: (error: unknown) => {
        if (this.auth.isCurrent(session.generation)) this.error.set(this.errorMessage(error));
      },
    });
  }

  private clearDraft(): void {
    this.mode.set('view');
    this.draftGeneration = undefined;
    this.form.reset({}, { emitEvent: false });
    this.emailForm.reset({}, { emitEvent: false });
    this.passwordForm.reset({}, { emitEvent: false });
    this.securityError.set('');
    this.uncertainResult.set(false);
  }

  startSecurity(kind: 'email' | 'password'): void {
    if (this.mode() !== 'view' || this.loading() || this.submitting()) return;
    const snapshot = this.auth.authenticationSnapshot();
    if (!snapshot) return;
    this.clearDraft();
    this.error.set('');
    this.feedback.set('');
    this.draftGeneration = snapshot.generation;
    this.mode.set(kind);
  }

  fieldInvalid(control: AbstractControl): boolean {
    return control.invalid && (control.touched || control.dirty);
  }

  passwordMismatch(): boolean {
    const control = this.passwordForm.controls.confirmPassword;
    return this.passwordForm.hasError('passwordMismatch') && (control.touched || control.dirty);
  }

  passwordUnchanged(): boolean {
    const control = this.passwordForm.controls.newPassword;
    return this.passwordForm.hasError('passwordUnchanged') && (control.touched || control.dirty);
  }

  saveCredentials(kind: 'email' | 'password'): void {
    if (this.mode() !== kind || this.loading() || this.submitting()) return;
    
    const snapshot = this.auth.authenticationSnapshot();
    if (!snapshot || snapshot.generation !== this.draftGeneration) { this.clearDraft(); return; }
    
    const form = kind === 'email' ? this.emailForm : this.passwordForm;
    this.emailForm.controls.newEmail.updateValueAndValidity({ emitEvent: false });
    form.markAllAsTouched();
    if (form.invalid) {
      this.securityError.set('Revisa los campos indicados. No se enviaron los cambios.');
      const first = Object.entries<AbstractControl>(form.controls).find(([, control]) => control.invalid)?.[0] ??
        (this.passwordUnchanged() ? 'newPassword' : 'confirmPassword');
      this.element.nativeElement.querySelector<HTMLInputElement>(`#${kind}-${first}`)?.focus();
      return;
    }

    const operation = kind === 'email' ? this.auth.changeEmail(this.emailForm.getRawValue()) :
      this.auth.changePassword(this.passwordForm.getRawValue());
    this.securityError.set('');
    this.uncertainResult.set(false);
    this.submitting.set(true);
    form.disable({ emitEvent: false });
    
    operation.pipe(
      finalize(() => { this.submitting.set(false); form.enable({ emitEvent: false }); }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      // El effect observa el motivo de cierre. Este callback no navega.
      next: () => this.clearDraft(),
      error: (error: unknown) => {
        
        if (!this.auth.isCurrent(snapshot.generation)) return;
        // Conservar solo el nuevo correo; no mantener contraseñas tras un error.
        this.emailForm.controls.currentPassword.reset('', { emitEvent: false });
        this.passwordForm.reset({}, { emitEvent: false });
        const status = error instanceof HttpErrorResponse ? error.status : undefined;
        const uncertain = status === 0 || status === undefined || status >= 500;
        this.uncertainResult.set(uncertain);
        this.securityError.set(uncertain
          ? 'No fue posible confirmar el resultado. El cambio podría haberse aplicado. Comprueba tu cuenta o inicia sesión nuevamente antes de repetirlo.'
          : status === 403 ? 'La contraseña actual no es correcta. Vuelve a escribirla.'
          : status === 409 ? 'El correo puede estar ocupado o la cuenta cambió durante la operación. Comprueba tus datos.'
          : status === 429 ? authErrorMessage(error)
          : status === 413 ? 'La solicitud es demasiado grande.'
          : 'Revisa los datos enviados. No se pudo completar el cambio.');
      },
    });
  }

  checkAccount(): void {
    if (this.submitting()) return;
    this.cancelEditing();
    this.refresh();
  }

  private errorMessage(error: unknown): string {
    const status = error instanceof HttpErrorResponse ? error.status : undefined;
    switch (status) {
      case 0: return 'No fue posible comunicarse con el servidor. Revisa tu conexión.';
      case 400: return 'Revisa los datos personales enviados. No son válidos.';
      case 401: return 'La sesión ya no es válida. Vuelve a iniciar sesión.';
      case 409: return 'Hay una actualización pendiente. Espera e inténtalo nuevamente.';
      case 413: return 'La solicitud es demasiado grande. Reduce los datos enviados.';
      case 503: return 'El servicio está temporalmente indisponible. Inténtalo más tarde.';
      default: return 'No se pudo actualizar la información de tu cuenta. Inténtalo más tarde.';
    }
  }
}
