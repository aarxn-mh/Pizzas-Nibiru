// El enum se comparte entre el esquema, las validaciones y los contratos.
export enum DiscountType {
  PERCENTAGE = 'PERCENTAGE',
  FIXED_AMOUNT = 'FIXED_AMOUNT',
}

export type CouponStatus = 'INACTIVE' | 'SCHEDULED' | 'EXPIRED' | 'CURRENT';

// Representación interna: nunca enviar estos importes directamente por HTTP.
export interface CouponData {
  code: string;
  description: string;
  discountType: DiscountType;
  valueUnits: number;
  startDate: Date;
  endDate: Date;
  minimumAmountCents: number;
  active: boolean;
}

export interface CouponDto {
  id: string;
  code: string;
  description: string;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  value: number;
  startDate: string;
  endDate: string;
  minimumAmount: number;
  active: boolean;
  status: CouponStatus;
}

export interface CreateCouponRequest {
  code: string;
  description: string;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  value: number;
  startDate: string;
  endDate: string;
  minimumAmount?: number;
  active?: boolean;
}

export type UpdateCouponRequest = Partial<Omit<CreateCouponRequest, 'code'>>;
export interface AdminCouponFilters {
  q?: string;
  discountType?: CreateCouponRequest['discountType'];
  active?: boolean;
  status?: CouponStatus;
}
export interface CouponResponse { ok: true; coupon: CouponDto; evaluatedAt: string; }
export interface CouponListResponse { ok: true; coupons: CouponDto[]; evaluatedAt: string; }
export interface CouponWriteResponse extends CouponResponse { msg: string; }
export interface CouponErrorResponse { ok: false; msg: string; }
export type CouponResult = CouponResponse | CouponListResponse | CouponWriteResponse | CouponErrorResponse;

export type CouponCalculation =
  | { applicable: true; discountCents: number; totalCents: number }
  | { applicable: false; reason: Exclude<CouponStatus, 'CURRENT'> | 'INVALID_SUBTOTAL' | 'INVALID_COUPON' | 'MINIMUM_AMOUNT' | 'UNREPRESENTABLE_RESULT' };
