import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, effect, ElementRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { AuthService } from '../../services/auth.service';
import { trimmedRequired } from '../../validators/auth.validators';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule],
  selector: 'app-profile-page',
  styleUrl: './profile-page.css',
  templateUrl: './profile-page.html',
})
export class ProfilePage {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly loading = signal(false);
  readonly editing = signal(false);
  readonly submitting = signal(false);
  readonly feedback = signal('');
  readonly form = new FormGroup({
    firstName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    lastName: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
    phone: new FormControl('', { nonNullable: true, validators: [trimmedRequired] }),
  });
  private draftGeneration: number | undefined;
  readonly error = signal('');
  readonly accountType = computed(() => this.auth.role() === 'ADMIN_ROLE' ? 'Administrador' : 'Cliente');
  private redirecting = false;

  constructor() {
    effect(() => {
      const user = this.auth.user();
      const navigation = this.router.currentNavigation();
      if (!user || (this.editing() && this.draftGeneration !== this.auth.authenticationSnapshot()?.generation)) {
        this.clearDraft();
        this.feedback.set('');
        this.error.set('');
      }
      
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
    if (this.loading() || this.editing() || this.submitting()) return;
    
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
    if (this.loading() || this.submitting() || this.editing()) return;
    const session = this.auth.authenticationSnapshot();
    if (!session) return;
    const { firstName, lastName, phone } = session.user;
    this.draftGeneration = session.generation;
    this.form.reset({ firstName, lastName, phone });
    this.error.set('');
    this.feedback.set('');
    this.editing.set(true);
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
    this.editing.set(false);
    this.draftGeneration = undefined;
    this.form.reset({}, { emitEvent: false });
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
