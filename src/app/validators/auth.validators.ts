import { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';

export const trimmedRequired: ValidatorFn = control =>
  typeof control.value === 'string' && control.value.trim() ? null : { required: true };

export const normalizedEmail: ValidatorFn = control => {
  const value: unknown = control.value;
  if (typeof value !== 'string' || !value.trim()) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim().toLowerCase()) ? null : { email: true };
};

// Mismos puntos de código Unicode que el backend; no modificar la contraseña.
export function unicodeLength(min: number, max: number): ValidatorFn {
  return control => {
    if (control.value === '') return null; // required informa primero.
    
    if (typeof control.value !== 'string') return { unicodeLength: true };
    
    const actual = [...control.value].length;
    return actual >= min && actual <= max ? null : { unicodeLength: { min, max, actual } };
  };
}

export function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  return matchingFields('password', 'confirmPassword')(group);
}

export function matchingFields(first: string, second: string): ValidatorFn {
  return group => {
    const password = group.get(first)?.value;
    const confirmation = group.get(second)?.value;
    return password && confirmation && password !== confirmation ? { passwordMismatch: true } : null;
  };
}
