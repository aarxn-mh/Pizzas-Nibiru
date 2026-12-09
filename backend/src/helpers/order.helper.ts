import { createHash } from 'node:crypto';
import type { AcceptedQuote, CreateOrderRequest, OrderDto, OrderReadData, OrderListFilters, OrderStatus } from '../interfaces/order.interface.js';
import type { CouponData } from '../interfaces/coupon.interface.js';
import { ORDER_STATUSES } from '../interfaces/order.interface.js';
import { normalizePurchaseSelection } from './purchase.helper.js';
import { isAllowedProductImage, isValidPriceCents, priceToCents } from '../models/product.model.js';
import { calculateCouponDiscount, discountValueToUnits, discountUnitsToValue, minimumAmountToCents, moneyCentsToAmount, normalizeCouponCode } from './coupon.helper.js';
import { DiscountType } from '../interfaces/coupon.interface.js';
import { Types } from 'mongoose';
import { isCanonicalDate, isMoneyCents, isValidCoupon } from './coupon.helper.js';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function fields(v: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k));
}
export function normalizeAcceptedQuote(value: unknown): AcceptedQuote | null {
  if (!object(value) || !fields(value, ['currency', 'items', 'subtotal', 'discount', 'total', 'coupon']) || value.currency !== 'MXN') return null;
  const selection = normalizePurchaseSelection({ items: Array.isArray(value.items) ? value.items.map(i => object(i) ? { productId: i.productId, quantity: i.quantity } : i) : value.items });
  if (!selection || !Array.isArray(value.items)) return null;
  const items: AcceptedQuote['items'] = []; let sum = 0n;
  for (let n = 0; n < value.items.length; n++) {
    const i = value.items[n], selected = selection.items[n]!;
    if (!object(i) || !fields(i, ['productId', 'quantity', 'name', 'image', 'unitPrice', 'lineSubtotal']) || typeof i.name !== 'string' || !i.name.trim() || i.name !== i.name.trim() || !isAllowedProductImage(i.image)) return null;
    const unit = priceToCents(i.unitPrice), line = priceToCents(i.lineSubtotal);
    if (unit === null || line === null || BigInt(unit) * BigInt(selected.quantity) !== BigInt(line)) return null;
    sum += BigInt(line);
    items.push({ ...selected, name: i.name, image: i.image, unitPrice: moneyCentsToAmount(unit), lineSubtotal: moneyCentsToAmount(line) });
  }
  const subtotal = priceToCents(value.subtotal), discount = minimumAmountToCents(value.discount), total = minimumAmountToCents(value.total);
  if (subtotal === null || discount === null || total === null || sum !== BigInt(subtotal) || BigInt(total) !== sum - BigInt(discount) || !object(value.coupon)) return null;
  const c = value.coupon; let coupon: AcceptedQuote['coupon'];
  if (c.status === 'NONE' && fields(c, ['status']) && discount === 0) coupon = { status: 'NONE' };
  else if (c.status === 'APPLIED' && fields(c, ['status', 'code', 'discountType', 'value'])) {
    const code = normalizeCouponCode(c.code), units = discountValueToUnits(c.discountType, c.value);
    if (code === null || units === null || (c.discountType !== 'PERCENTAGE' && c.discountType !== 'FIXED_AMOUNT')) return null;
    // Solo aritmética de la precondición; vigencia y mínimo reales se consultan después.
    const arithmetic = calculateCouponDiscount(subtotal, { code, description: 'Precondición', discountType: c.discountType as DiscountType,
      valueUnits: units, minimumAmountCents: 0, active: true, startDate: new Date('2000-01-01T00:00:00.000Z'), endDate: new Date('2100-01-01T00:00:00.000Z') }, new Date('2027-01-01T00:00:00.000Z'));
    if (!arithmetic.applicable || arithmetic.discountCents !== discount || arithmetic.totalCents !== total) return null;
    coupon = { status: 'APPLIED', code, discountType: c.discountType, value: discountUnitsToValue(c.discountType, units) };
  } else return null;
  return { currency: 'MXN', items, subtotal: moneyCentsToAmount(subtotal), discount: moneyCentsToAmount(discount), total: moneyCentsToAmount(total), coupon };
}
export function normalizeOrderRequest(body: unknown): CreateOrderRequest | null {
  if (!object(body) || !fields(body, ['items', 'deliveryType', 'paymentMethod', 'acceptedQuote', 'idempotencyKey'], ['couponCode', 'address'])) return null;
  const selection = normalizePurchaseSelection({ items: body.items, ...(Object.hasOwn(body, 'couponCode') ? { couponCode: body.couponCode } : {}) });
  const quote = normalizeAcceptedQuote(body.acceptedQuote);
  if (!selection || !quote || body.paymentMethod !== 'CASH' || !['PICKUP', 'DELIVERY'].includes(String(body.deliveryType)) || typeof body.idempotencyKey !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.idempotencyKey)) return null;
  if (JSON.stringify(selection.items) !== JSON.stringify(quote.items.map(i => ({ productId: i.productId, quantity: i.quantity }))) ||
      (selection.couponCode === undefined ? quote.coupon.status !== 'NONE' : quote.coupon.status !== 'APPLIED' || quote.coupon.code !== selection.couponCode)) return null;
  let address: string | undefined;
  if (body.deliveryType === 'DELIVERY') {
    if (typeof body.address !== 'string' || !(address = body.address.trim()) || [...address].length > 500) return null;
  } else if (Object.hasOwn(body, 'address')) return null;
  return { ...selection, deliveryType: body.deliveryType as 'PICKUP' | 'DELIVERY', ...(address === undefined ? {} : { address }), paymentMethod: 'CASH', acceptedQuote: quote, idempotencyKey: body.idempotencyKey.toLowerCase() };
}
export function quoteFingerprint(q: AcceptedQuote): string {
  return JSON.stringify({ currency: q.currency, items: q.items.map(i => ({ productId: i.productId, quantity: i.quantity, name: i.name, image: i.image,
    unitPriceCents: priceToCents(i.unitPrice), lineSubtotalCents: priceToCents(i.lineSubtotal) })), subtotalCents: priceToCents(q.subtotal),
    discountCents: minimumAmountToCents(q.discount), totalCents: minimumAmountToCents(q.total), coupon: q.coupon.status === 'NONE' ? null :
      { code: q.coupon.code, discountType: q.coupon.discountType, valueUnits: discountValueToUnits(q.coupon.discountType, q.coupon.value) } });
}
export function orderRequestHash(r: CreateOrderRequest): string {
  return createHash('sha256').update(JSON.stringify({ items: r.items, couponCode: r.couponCode ?? null, deliveryType: r.deliveryType,
    address: r.address ?? null, paymentMethod: r.paymentMethod, acceptedQuote: quoteFingerprint(r.acceptedQuote) })).digest('hex');
}
export function toOrderDto(order: OrderReadData): OrderDto {
  return { id: order._id.toHexString(), currency: 'MXN', items: order.items.map(i => ({ productId: i.product.toHexString(), name: i.name, image: i.image,
    quantity: i.quantity, unitPrice: moneyCentsToAmount(i.unitPriceCents), lineSubtotal: moneyCentsToAmount(i.lineSubtotalCents) })),
    subtotal: moneyCentsToAmount(order.subtotalCents), discount: moneyCentsToAmount(order.discountCents), total: moneyCentsToAmount(order.totalCents),
    coupon: order.coupon ? { code: order.coupon.code, discountType: order.coupon.discountType, value: discountUnitsToValue(order.coupon.discountType, order.coupon.valueUnits) } : null,
    deliveryType: order.deliveryType, ...(order.deliveryType === 'DELIVERY' ? { address: order.address! } : {}), paymentMethod: order.paymentMethod,
    status: order.status, createdAt: order.createdAt.toISOString() };
}

export function normalizeOrderId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) ? value.toLowerCase() : null;
}

export function normalizeOrderFilters(originalUrl: string, parsed: unknown): OrderListFilters | null {
  if (!object(parsed)) return null;
  const query = new URLSearchParams(originalUrl.split('?')[1] ?? '');
  
  if (Object.keys(parsed).length !== query.size) return null;
  
  for (const [key, value] of query) {
    if (!['status', 'page'].includes(key) || query.getAll(key).length !== 1 || typeof parsed[key] !== 'string' || parsed[key] !== value) return null;
  }
  
  const status = query.get('status');
  if (status !== null && !ORDER_STATUSES.includes(status as OrderStatus)) return null;
  
  const rawPage = query.get('page') ?? '1';
  if (!/^[1-9]\d*$/.test(rawPage)) return null;
  
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || !Number.isSafeInteger((page - 1) * 20)) return null;
  return { page, ...(status === null ? {} : { status: status as OrderStatus }) };
}

export function assertHistoricalOrder(value: unknown): asserts value is OrderReadData {
  const invalid = () => { throw new Error('Datos históricos inconsistentes.'); };
  if (!object(value)) return invalid();
  
  const o = value;
  if (!(o._id instanceof Types.ObjectId) || !isCanonicalDate(o.createdAt) || !ORDER_STATUSES.includes(o.status as OrderStatus) ||
      !['PICKUP', 'DELIVERY'].includes(o.deliveryType as string) || o.paymentMethod !== 'CASH' ||
      !Array.isArray(o.items) || o.items.length < 1 || o.items.length > 100 || !isValidPriceCents(o.subtotalCents) ||
      !isMoneyCents(o.discountCents) || !isMoneyCents(o.totalCents)) return invalid();
  if (o.deliveryType === 'DELIVERY' ? typeof o.address !== 'string' || !o.address.trim() || o.address !== o.address.trim() || [...o.address].length > 500 : o.address !== undefined) return invalid();
  
  let subtotal = 0n, quantity = 0n;
  const seen = new Set<string>();
  for (const item of o.items) {
    if (!object(item) || !(item.product instanceof Types.ObjectId) || typeof item.name !== 'string' || !item.name.trim() || item.name !== item.name.trim() ||
        !isAllowedProductImage(item.image) || typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
        !isValidPriceCents(item.unitPriceCents) || !isValidPriceCents(item.lineSubtotalCents) ||
        BigInt(item.unitPriceCents) * BigInt(item.quantity) !== BigInt(item.lineSubtotalCents)) return invalid();
    const id = item.product.toHexString(); if (seen.has(id)) return invalid(); seen.add(id);
    subtotal += BigInt(item.lineSubtotalCents); quantity += BigInt(item.quantity);
  }
  
  if (quantity > BigInt(Number.MAX_SAFE_INTEGER) || subtotal !== BigInt(o.subtotalCents) || o.discountCents > o.subtotalCents ||
      subtotal - BigInt(o.discountCents) !== BigInt(o.totalCents)) return invalid();
  if (o.coupon === undefined) { if (o.discountCents !== 0) return invalid(); }
  else {
    const c = o.coupon;
    if (!object(c) || !(c.reference instanceof Types.ObjectId)) return invalid();
    
    const data = { code: c.code, description: c.description, discountType: c.discountType, valueUnits: c.valueUnits,
      minimumAmountCents: c.minimumAmountCents, startDate: c.startDate, endDate: c.endDate, active: true };
    // Las condiciones se comprueban en el instante histórico, nunca con el reloj actual.
    const historicalCoupon = data as CouponData;
    if (!isValidCoupon(historicalCoupon)) return invalid();
    
    const calculation = calculateCouponDiscount(o.subtotalCents, historicalCoupon, o.createdAt);
    if (!calculation.applicable || calculation.discountCents !== o.discountCents || calculation.totalCents !== o.totalCents) return invalid();
  }
}
