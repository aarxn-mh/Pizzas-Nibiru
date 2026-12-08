import type { AuthUser } from './auth.interface.js';

// Datos administrativos de una cuenta, no el usuario de la sesión.
export interface AdminUserDto extends Pick<AuthUser, 'id' | 'firstName' | 'lastName' | 'email' | 'phone'> {
  role: 'CLIENT_ROLE' | 'ADMIN_ROLE';
  active: boolean;
}

export type UpdateAdminUserRequest = Partial<Pick<AdminUserDto, 'firstName' | 'lastName' | 'phone' | 'active'>>;
export interface AdminUserFilters { q?: string; role?: AdminUserDto['role']; active?: boolean; }
export interface AdminUserResponse { ok: true; user: AdminUserDto; }
export interface AdminUserListResponse { ok: true; users: AdminUserDto[]; }
export interface AdminUserWriteResponse extends AdminUserResponse { msg: string; }
export interface AdminUserErrorResponse { ok: false; msg: string; }
export type AdminUserResult = AdminUserResponse | AdminUserListResponse | AdminUserWriteResponse | AdminUserErrorResponse;
