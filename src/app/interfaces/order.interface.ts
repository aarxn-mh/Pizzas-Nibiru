import { CheckoutErrorResponse, CheckoutQuoteRequest, CheckoutQuoteResponse } from './checkout.interface';
export const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];
export type AcceptedQuote = Omit<CheckoutQuoteResponse['quote'], 'coupon'> & {
  readonly coupon: Exclude<CheckoutQuoteResponse['quote']['coupon'], { status: 'REJECTED' }>;
};
export interface CreateOrderRequest extends CheckoutQuoteRequest {
  readonly deliveryType: 'PICKUP' | 'DELIVERY'; readonly address?: string; readonly paymentMethod: 'CASH';
  readonly acceptedQuote: AcceptedQuote; readonly idempotencyKey: string;
}
export interface OrderDto extends Omit<CheckoutQuoteResponse['quote'], 'coupon'> {
  readonly id: string; readonly coupon: { readonly code: string; readonly discountType: 'PERCENTAGE' | 'FIXED_AMOUNT'; readonly value: number } | null;
  readonly deliveryType: 'PICKUP' | 'DELIVERY'; readonly address?: string; readonly paymentMethod: 'CASH';
  readonly status: OrderStatus; readonly createdAt: string;
}
export interface CreateOrderResponse { readonly ok: true; readonly msg: string; readonly order: OrderDto; }
export interface OrderErrorResponse extends CheckoutErrorResponse {
  readonly quote?: CheckoutQuoteResponse['quote']; readonly evaluatedAt?: string;
}
export interface OrderFilters { readonly status?: OrderStatus; readonly page?: number; }
export interface OrderListResponse {
  readonly ok: true; readonly orders: readonly OrderDto[];
  readonly pagination: { readonly page: number; readonly pageSize: 20; readonly hasNext: boolean };
}
export interface OrderResponse { readonly ok: true; readonly order: OrderDto; }
