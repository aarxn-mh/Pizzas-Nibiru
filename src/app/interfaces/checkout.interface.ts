export interface CheckoutQuoteRequest {
  readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  readonly couponCode?: string;
}
export type QuoteCoupon =
  | { readonly status: 'NONE' }
  | { readonly status: 'APPLIED'; readonly code: string; readonly discountType: 'PERCENTAGE' | 'FIXED_AMOUNT'; readonly value: number }
  | { readonly status: 'REJECTED'; readonly code: string; readonly reason: 'NOT_APPLICABLE' | 'MINIMUM_AMOUNT'; readonly msg: string };
export interface CheckoutQuoteLine {
  readonly productId: string; readonly name: string; readonly image: string; readonly quantity: number;
  readonly unitPrice: number; readonly lineSubtotal: number;
}
export interface CheckoutQuoteResponse {
  readonly ok: true;
  readonly evaluatedAt: string;
  readonly quote: {
    readonly currency: 'MXN'; readonly items: readonly CheckoutQuoteLine[];
    readonly subtotal: number; readonly discount: number; readonly total: number; readonly coupon: QuoteCoupon;
  };
}
export interface CheckoutIssue { readonly productId: string; readonly code: 'UNAVAILABLE'; readonly msg: string; }
export interface CheckoutErrorResponse {
  readonly ok: false; readonly msg: string; readonly code?: string; readonly issues?: readonly CheckoutIssue[];
}
export interface CartUnavailableResponse extends CheckoutErrorResponse {
  readonly code: 'CART_UNAVAILABLE'; readonly issues: readonly CheckoutIssue[];
}
export interface AmountOutOfRangeResponse extends CheckoutErrorResponse { readonly code: 'AMOUNT_OUT_OF_RANGE'; }
