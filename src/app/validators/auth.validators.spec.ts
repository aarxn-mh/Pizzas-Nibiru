import { FormControl, FormGroup, Validators } from '@angular/forms';
import { matchingFields, normalizedEmail, passwordsMatch, trimmedRequired, unicodeLength } from './auth.validators';

describe('auth validators', () => {
  it('counts Unicode code points without transforming values', () => {
    const control = new FormControl('', [Validators.required, unicodeLength(8, 20)]);
    for (const value of ['x'.repeat(8), '🔭'.repeat(20), '  abcdef  ']) {
      control.setValue(value); expect(control.valid).toBe(true); expect(control.value).toBe(value);
    }
    for (const value of ['', '🔭'.repeat(7), 'x'.repeat(21)]) { control.setValue(value); expect(control.invalid).toBe(true); }
    const login = new FormControl('x', [Validators.required, unicodeLength(1, 128)]);
    expect(login.valid).toBe(true); login.setValue('🔭'.repeat(128)); expect(login.valid).toBe(true);
    login.setValue('🔭'.repeat(129)); expect(login.invalid).toBe(true);
  });
  it('validates trimmed personal data and normalized email', () => {
    const control = new FormControl('  ', [trimmedRequired, normalizedEmail]); expect(control.hasError('required')).toBe(true);
    control.setValue(' ANA@EXAMPLE.COM '); expect(control.valid).toBe(true);
    control.setValue('a@@example.com'); expect(control.hasError('email')).toBe(true);
  });
  it('separates required and mismatch errors and permits correction', () => {
    const group = new FormGroup({ password: new FormControl('abcdefgh'), confirmPassword: new FormControl('', Validators.required) }, { validators: passwordsMatch });
    expect(group.hasError('passwordMismatch')).toBe(false);
    group.controls.confirmPassword.setValue('different'); expect(group.hasError('passwordMismatch')).toBe(true);
    group.controls.confirmPassword.setValue('abcdefgh'); expect(group.valid).toBe(true);
  });

  it('compares configurable password controls without changing registration compatibility', () => {
    const group = new FormGroup({ newPassword: new FormControl('🔭'.repeat(8)), confirmPassword: new FormControl('') },
      { validators: matchingFields('newPassword', 'confirmPassword') });
    expect(group.hasError('passwordMismatch')).toBe(false);
    group.controls.confirmPassword.setValue('Otra'); expect(group.hasError('passwordMismatch')).toBe(true);
    group.controls.confirmPassword.setValue('🔭'.repeat(8)); expect(group.valid).toBe(true);
  });
});
