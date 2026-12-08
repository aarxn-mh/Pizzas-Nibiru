import type { CouponData } from './coupon.interface.js';

export interface CheckoutQuoteRequest {
  items: { productId: string; quantity: number }[];
  couponCode?: string;
}

export type QuoteCoupon =
  | { status: 'NONE' }
  | { status: 'APPLIED'; code: string; discountType: 'PERCENTAGE' | 'FIXED_AMOUNT'; value: number }
  | { status: 'REJECTED'; code: string; reason: 'NOT_APPLICABLE' | 'MINIMUM_AMOUNT'; msg: string };

export interface CheckoutQuoteResponse {
  ok: true;
  evaluatedAt: string;
  quote: {
    currency: 'MXN';
    items: {
      productId: string; name: string; image: string; quantity: number;
      unitPrice: number; lineSubtotal: number;
    }[];
    subtotal: number;
    discount: number;
    total: number;
    coupon: QuoteCoupon;
  };
}

export interface CheckoutIssue { productId: string; code: 'UNAVAILABLE'; msg: string; }
export interface CheckoutErrorResponse {
  ok: false;
  msg: string;
  code?: string;
  issues?: CheckoutIssue[];
}
export type CheckoutResponse = CheckoutQuoteResponse | CheckoutErrorResponse;

// Contexto interno para reutilizar al crear pedidos. 
export interface PurchaseProduct {
  productId: string; categoryId: string; name: string; image: string; priceCents: number;
}
export interface PurchaseLine extends PurchaseProduct { quantity: number; lineSubtotalCents: number; }
export interface PurchaseCoupon { couponId: string; data: CouponData; }
export interface PurchaseEvaluation {
  evaluatedAt: Date;
  lines: PurchaseLine[];
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  coupon: Exclude<QuoteCoupon, { status: 'APPLIED' }> | ({ status: 'APPLIED' } & PurchaseCoupon);
}
