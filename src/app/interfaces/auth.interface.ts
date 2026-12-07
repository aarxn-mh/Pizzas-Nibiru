export interface LoginRequest { email: string; password: string; }
export interface RegisterRequest extends LoginRequest {
  firstName: string; lastName: string; phone: string; confirmPassword: string;
}
export interface AuthUser {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  readonly role: 'CLIENT_ROLE' | 'ADMIN_ROLE';
}

export interface LoginResponse { ok: true; token: string; expiresIn: number; user: AuthUser; }
export interface RegisterResponse { ok: true; msg: string; }
export interface MeResponse { ok: true; user: AuthUser; }
export interface ApiErrorResponse { ok: false; msg: string; }

export interface UpdateProfileRequest {
  firstName?: string;
  lastName?: string;
  phone?: string;
}

export interface ChangeEmailRequest {
  newEmail: string;
  currentPassword: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface ChangeCredentialsResponse { ok: true; msg: string; }
