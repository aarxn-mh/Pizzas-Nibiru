export interface AdminUserDto {
  readonly id: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly phone: string;
  readonly role: 'CLIENT_ROLE' | 'ADMIN_ROLE';
  readonly active: boolean;
}

export interface AdminUserFilters { q?: string; role?: AdminUserDto['role']; active?: boolean; }
export type UpdateUserRequest = Partial<Pick<AdminUserDto, 'firstName' | 'lastName' | 'phone' | 'active'>>;
export interface UsersResponse { ok: true; users: readonly AdminUserDto[]; }
export interface UserResponse { ok: true; user: AdminUserDto; }
export interface UserMutationResponse extends UserResponse { msg: string; }
