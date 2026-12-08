export type DiscountType = 'PERCENTAGE' | 'FIXED_AMOUNT';
export type CouponStatus = 'INACTIVE' | 'SCHEDULED' | 'EXPIRED' | 'CURRENT';

export interface CouponDto {
  readonly id: string;
  readonly code: string;
  readonly description: string;
  readonly discountType: DiscountType;
  readonly value: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly minimumAmount: number;
  readonly active: boolean;
  readonly status: CouponStatus;
}
export interface CreateCouponRequest {
  code: string;
  description: string;
  discountType: DiscountType;
  value: number;
  startDate: string;
  endDate: string;
  minimumAmount?: number;
  active?: boolean;
}
export type UpdateCouponRequest = Partial<Omit<CreateCouponRequest, 'code'>>;
export interface CouponFilters { q?: string; discountType?: DiscountType; active?: boolean; status?: CouponStatus; }
export interface CouponResponse { ok: true; coupon: CouponDto; evaluatedAt: string; }
export interface CouponsResponse { ok: true; coupons: readonly CouponDto[]; evaluatedAt: string; }
export interface CouponMutationResponse extends CouponResponse { msg: string; }
