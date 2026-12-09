import type { Types } from 'mongoose';
import type { CheckoutQuoteRequest, CheckoutQuoteResponse } from './checkout.interface.js';
import type { CouponData } from './coupon.interface.js';

export const ORDER_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];
export type AcceptedQuote = Omit<CheckoutQuoteResponse['quote'], 'coupon'> & {
  coupon: Exclude<CheckoutQuoteResponse['quote']['coupon'], { status: 'REJECTED' }>;
};
export interface CreateOrderRequest extends CheckoutQuoteRequest {
  deliveryType: 'PICKUP' | 'DELIVERY'; address?: string; paymentMethod: 'CASH';
  acceptedQuote: AcceptedQuote; idempotencyKey: string;
}
export interface OrderData {
  user: Types.ObjectId;
  items: { product: Types.ObjectId; name: string; image: string; quantity: number; unitPriceCents: number; lineSubtotalCents: number }[];
  subtotalCents: number; discountCents: number; totalCents: number;
  coupon?: Omit<CouponData, 'active'> & { reference: Types.ObjectId };
  deliveryType: 'PICKUP' | 'DELIVERY'; address?: string; paymentMethod: 'CASH'; status: OrderStatus;
  createdAt: Date; idempotencyKey: string; requestHash: string;
}
export interface OrderDto extends Omit<CheckoutQuoteResponse['quote'], 'coupon'> {
  id: string; coupon: { code: string; discountType: 'PERCENTAGE' | 'FIXED_AMOUNT'; value: number } | null;
  deliveryType: 'PICKUP' | 'DELIVERY'; address?: string; paymentMethod: 'CASH'; status: OrderStatus; createdAt: string;
}

export type OrderReadData = Omit<OrderData, 'user' | 'idempotencyKey' | 'requestHash'> & { _id: Types.ObjectId };
export interface OrderListFilters { status?: OrderStatus; page: number; }
export interface OrderPagination { page: number; pageSize: 20; hasNext: boolean; }
export interface OrderListResponse { ok: true; orders: OrderDto[]; pagination: OrderPagination; }
export interface OrderResponse { ok: true; order: OrderDto; }
export interface OrderReadErrorResponse { ok: false; msg: string; }
export interface CancelOrderResponse { ok: true; msg: string; order: OrderDto; }
export interface OrderNotCancellableResponse {
  ok: false; msg: string; code: 'ORDER_NOT_CANCELLABLE'; order: OrderDto;
}
