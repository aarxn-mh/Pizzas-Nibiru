import { Types } from 'mongoose';
import type { CheckoutIssue, CheckoutQuoteRequest, CheckoutQuoteResponse, QuoteCoupon, PurchaseCoupon, PurchaseEvaluation, PurchaseProduct } from '../interfaces/checkout.interface.js';
import { ProductModel, centsToPrice, isAllowedProductImage, isValidPriceCents } from '../models/product.model.js';
import { CategoryModel } from '../models/category.model.js';
import { CouponModel } from '../models/coupon.model.js';
import { calculateCouponDiscount, discountUnitsToValue, moneyCentsToAmount, isCanonicalDate, isMoneyCents, isValidCoupon, normalizeCouponCode } from './coupon.helper.js';

type FailureKind = 'INVALID_REQUEST' | 'CART_UNAVAILABLE' | 'AMOUNT_OUT_OF_RANGE' | 'INVALID_DATA';
export class PurchaseError extends Error {
  constructor(readonly kind: FailureKind, readonly issues?: CheckoutIssue[]) {
    super(kind);
    this.name = 'PurchaseError';
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function canonicalId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/.test(value);
}
function storedId(value: unknown): string {
  // lean() conserva ObjectId y no aplica defaults ni conversiones del esquema.
  if (!(value instanceof Types.ObjectId)) throw new PurchaseError('INVALID_DATA');
  return value.toHexString();
}

export function normalizePurchaseSelection(body: unknown): CheckoutQuoteRequest | null {
  if (!object(body) || Object.keys(body).some(key => !['items', 'couponCode'].includes(key)) ||
      !Object.hasOwn(body, 'items') || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) return null;
  const items: CheckoutQuoteRequest['items'] = [], ids = new Set<string>();
  let quantitySum = 0n;
  
  for (const item of body.items) {
    if (!object(item) || Object.keys(item).length !== 2 || !Object.hasOwn(item, 'productId') || !Object.hasOwn(item, 'quantity') ||
        typeof item.productId !== 'string' || !/^[a-f\d]{24}$/i.test(item.productId) ||
        typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1) return null;
    const productId = item.productId.toLowerCase();
    if (ids.has(productId)) return null;
    ids.add(productId);
    quantitySum += BigInt(item.quantity);
    if (quantitySum > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    items.push({ productId, quantity: item.quantity });
  }

  if (!Object.hasOwn(body, 'couponCode')) return { items };
  const couponCode = normalizeCouponCode(body.couponCode);
  return couponCode === null ? null : { items, couponCode };
}

function assertProduct(product: PurchaseProduct): void {
  if (!canonicalId(product.productId) || !canonicalId(product.categoryId) ||
      typeof product.name !== 'string' || !product.name.trim() || product.name !== product.name.trim() ||
      !isAllowedProductImage(product.image) || !isValidPriceCents(product.priceCents)) throw new PurchaseError('INVALID_DATA');
}

// Dos lecturas agrupadas, independientemente del número de líneas. No hay populate por producto.
export async function loadPurchaseProducts(selection: CheckoutQuoteRequest): Promise<PurchaseProduct[]> {
  const records = await ProductModel.find({ _id: { $in: selection.items.map(item => item.productId) }, active: true, available: true })
    .select('name image priceCents category active available').lean();
  const products = records.map(record => {
    const product: PurchaseProduct = { productId: storedId(record._id), categoryId: storedId(record.category),
      name: record.name, image: record.image, priceCents: record.priceCents };
    assertProduct(product);
    if (record.active !== true || record.available !== true) throw new PurchaseError('INVALID_DATA');
    return product;
  });
  
  const categories = await CategoryModel.find({ _id: { $in: [...new Set(products.map(product => product.categoryId))] }, active: true })
    .select('active').lean();
  const activeCategories = new Set(categories.map(category => {
    if (category.active !== true) throw new PurchaseError('INVALID_DATA');
    return storedId(category._id);
  }));

  const byId = new Map(products.map(product => [product.productId, product]));
  const issues: CheckoutIssue[] = [];
  for (const item of selection.items) {
    const product = byId.get(item.productId);
    if (!product || !activeCategories.has(product.categoryId)) issues.push({ productId: item.productId,
      code: 'UNAVAILABLE', msg: 'El producto no está disponible para continuar.' });
  }
  
  if (issues.length) throw new PurchaseError('CART_UNAVAILABLE', issues);
  return selection.items.map(item => byId.get(item.productId)!);
}

export async function loadPurchaseCoupon(code: string | undefined): Promise<PurchaseCoupon | null> {
  if (code === undefined) return null;
  const record = await CouponModel.findOne({ code })
    .select('code description discountType valueUnits startDate endDate minimumAmountCents active').lean();
  if (!record) return null;
  
  if (!isValidCoupon(record) || record.code !== code) throw new PurchaseError('INVALID_DATA');
  return { couponId: storedId(record._id), data: {
    code: record.code, description: record.description, discountType: record.discountType, valueUnits: record.valueUnits,
    startDate: new Date(record.startDate), endDate: new Date(record.endDate),
    minimumAmountCents: record.minimumAmountCents, active: record.active,
  } };
}

function representableMoney(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER) || !isMoneyCents(Number(value))) {
    throw new PurchaseError('AMOUNT_OUT_OF_RANGE');
  }
  return Number(value);
}

// Cálculo sin consultas, sin reloj implícito y sin objetos HTTP: comprobable por separado.
export function calculatePurchase(
  request: CheckoutQuoteRequest, products: readonly PurchaseProduct[], coupon: PurchaseCoupon | null, now: Date,
): PurchaseEvaluation {
  const selection = normalizePurchaseSelection(request);
  if (!selection) throw new PurchaseError('INVALID_REQUEST');
  if (!isCanonicalDate(now)) throw new PurchaseError('INVALID_DATA');
  const byId = new Map<string, PurchaseProduct>();
  for (const product of products) {
    assertProduct(product);
    if (byId.has(product.productId)) throw new PurchaseError('INVALID_DATA');
    byId.set(product.productId, product);
  }
  if (byId.size !== selection.items.length) throw new PurchaseError('INVALID_DATA');
  let subtotal = 0n;
  const lines = selection.items.map(item => {
    const product = byId.get(item.productId);
    if (!product) throw new PurchaseError('INVALID_DATA');
    const lineSubtotalCents = representableMoney(BigInt(product.priceCents) * BigInt(item.quantity));
    subtotal += BigInt(lineSubtotalCents);
    return { ...product, quantity: item.quantity, lineSubtotalCents };
  });
  const subtotalCents = representableMoney(subtotal);
  const result: PurchaseEvaluation = { evaluatedAt: new Date(now), lines, subtotalCents,
    discountCents: 0, totalCents: subtotalCents, coupon: { status: 'NONE' } };
  if (selection.couponCode === undefined) {
    if (coupon !== null) throw new PurchaseError('INVALID_DATA');
    return result;
  }
  if (coupon !== null && (!canonicalId(coupon.couponId) || !isValidCoupon(coupon.data) || coupon.data.code !== selection.couponCode)) {
    throw new PurchaseError('INVALID_DATA');
  }
  if (coupon !== null) {
    const calculation = calculateCouponDiscount(subtotalCents, coupon.data, now);
    if (calculation.applicable) {
      result.discountCents = calculation.discountCents;
      result.totalCents = calculation.totalCents;
      result.coupon = { status: 'APPLIED', couponId: coupon.couponId, data: { ...coupon.data,
        startDate: new Date(coupon.data.startDate), endDate: new Date(coupon.data.endDate) } };
      return result;
    }
    if (calculation.reason === 'UNREPRESENTABLE_RESULT') throw new PurchaseError('AMOUNT_OUT_OF_RANGE');
    if (calculation.reason === 'INVALID_COUPON' || calculation.reason === 'INVALID_SUBTOTAL') throw new PurchaseError('INVALID_DATA');
    if (calculation.reason === 'MINIMUM_AMOUNT') {
      result.coupon = { status: 'REJECTED', code: selection.couponCode, reason: 'MINIMUM_AMOUNT',
        msg: 'El subtotal no alcanza el monto mínimo requerido por el cupón.' };
      return result;
    }
  }
  result.coupon = { status: 'REJECTED', code: selection.couponCode, reason: 'NOT_APPLICABLE',
    msg: 'El cupón no puede aplicarse en este momento.' };
  return result;
}

// Lecturas informativas: no son una transacción ni reservan precios o disponibilidad.
// OrderController deberá ejecutar de nuevo esta evaluación antes de guardar el pedido.
export async function evaluatePurchase(body: unknown, clock: () => Date = () => new Date()): Promise<PurchaseEvaluation> {
  const selection = normalizePurchaseSelection(body);
  if (!selection) throw new PurchaseError('INVALID_REQUEST');
  const products = await loadPurchaseProducts(selection);
  const coupon = await loadPurchaseCoupon(selection.couponCode);
  return calculatePurchase(selection, products, coupon, clock());
}

export function toCheckoutQuoteResponse(evaluation: PurchaseEvaluation): CheckoutQuoteResponse {
    const coupon = evaluation.coupon;
    const publicCoupon: QuoteCoupon = coupon.status === 'APPLIED' ? {
      status: 'APPLIED', code: coupon.data.code, discountType: coupon.data.discountType,
      value: discountUnitsToValue(coupon.data.discountType, coupon.data.valueUnits),
    } : coupon.status === 'REJECTED' ? { status: 'REJECTED', code: coupon.code, reason: coupon.reason, msg: coupon.msg } : { status: 'NONE' };
    return { ok: true, evaluatedAt: evaluation.evaluatedAt.toISOString(), quote: {
      currency: 'MXN', items: evaluation.lines.map(line => ({ productId: line.productId, name: line.name,
        image: line.image, quantity: line.quantity, unitPrice: centsToPrice(line.priceCents), lineSubtotal: centsToPrice(line.lineSubtotalCents) })),
      subtotal: centsToPrice(evaluation.subtotalCents), discount: moneyCentsToAmount(evaluation.discountCents),
      total: moneyCentsToAmount(evaluation.totalCents), coupon: publicCoupon,
    } };
}
