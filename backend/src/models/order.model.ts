import { Schema, model } from 'mongoose';
import type { OrderData } from '../interfaces/order.interface.js';
import { ORDER_STATUSES } from '../interfaces/order.interface.js';
import { calculateCouponDiscount, isCanonicalDate, isMoneyCents } from '../helpers/coupon.helper.js';
import { isAllowedProductImage, isValidPriceCents } from './product.model.js';

const money = { type: Number, required: true, cast: false, validate: isMoneyCents };
const text = { type: String, required: true, cast: false };
const item = new Schema({
  product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  name: { ...text, validate: (v: string) => !!v.trim() && v === v.trim() },
  image: { ...text, validate: isAllowedProductImage },
  quantity: { type: Number, required: true, cast: false, validate: (v: number) => Number.isSafeInteger(v) && v > 0 },
  unitPriceCents: { ...money, validate: isValidPriceCents }, lineSubtotalCents: { ...money, validate: isValidPriceCents },
}, { _id: false, strict: 'throw' });
const coupon = new Schema({
  reference: { type: Schema.Types.ObjectId, ref: 'Coupon', required: true },
  code: text, description: text, discountType: { ...text, enum: ['PERCENTAGE', 'FIXED_AMOUNT'] },
  valueUnits: { type: Number, required: true, cast: false }, minimumAmountCents: money,
  startDate: { type: Date, required: true }, endDate: { type: Date, required: true },
}, { _id: false, strict: 'throw' });
const schema = new Schema<OrderData>({
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  items: { type: [item], required: true }, subtotalCents: { ...money, validate: isValidPriceCents },
  coupon: { type: coupon, required: false }, discountCents: money, totalCents: money,
  deliveryType: { ...text, enum: ['PICKUP', 'DELIVERY'] }, address: { type: String, cast: false },
  paymentMethod: { ...text, enum: ['CASH'] }, status: { ...text, enum: ORDER_STATUSES },
  createdAt: { type: Date, required: true, immutable: true, validate: isCanonicalDate },
  idempotencyKey: { ...text, immutable: true, select: false, match: /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/ },
  requestHash: { ...text, immutable: true, select: false, match: /^[a-f0-9]{64}$/ },
}, { collection: 'orders', strict: 'throw', toJSON: { transform: (_doc, ret) => { const { idempotencyKey: _key, requestHash: _hash, ...safe } = ret; return safe; } } });

schema.pre('validate', function() {
  if (this.isNew && this.status !== 'PENDING') this.invalidate('status', 'Un pedido nuevo debe estar pendiente.');
  if (this.deliveryType === 'DELIVERY' ? typeof this.address !== 'string' || !this.address.trim() || this.address !== this.address.trim() || [...this.address].length > 500 : this.address !== undefined)
    this.invalidate('address', 'Dirección incompatible con la entrega.');
  try {
    if (!this.items.length || this.items.length > 100 || new Set(this.items.map(i => i.product.toString())).size !== this.items.length) throw new Error();
    let subtotal = 0n, quantity = 0n;
    for (const line of this.items) {
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || !isValidPriceCents(line.unitPriceCents) || !isValidPriceCents(line.lineSubtotalCents) ||
          BigInt(line.unitPriceCents) * BigInt(line.quantity) !== BigInt(line.lineSubtotalCents)) throw new Error();
      subtotal += BigInt(line.lineSubtotalCents); quantity += BigInt(line.quantity);
    }
    if (quantity > BigInt(Number.MAX_SAFE_INTEGER) || subtotal !== BigInt(this.subtotalCents) || !isValidPriceCents(this.subtotalCents) ||
        !isMoneyCents(this.discountCents) || !isMoneyCents(this.totalCents) || BigInt(this.totalCents) !== subtotal - BigInt(this.discountCents)) throw new Error();
    if (this.coupon) {
      const c = this.coupon;
      const result = calculateCouponDiscount(this.subtotalCents, { code: c.code, description: c.description, discountType: c.discountType,
        valueUnits: c.valueUnits, minimumAmountCents: c.minimumAmountCents, startDate: c.startDate, endDate: c.endDate, active: true }, this.createdAt);
      if (!result.applicable || result.discountCents !== this.discountCents || result.totalCents !== this.totalCents) throw new Error();
    } else if (this.discountCents !== 0) throw new Error();
  } catch { this.invalidate('items', 'Los datos históricos e importes del pedido no son coherentes.'); }
});
schema.index({ user: 1, idempotencyKey: 1 }, { unique: true, name: 'order_user_idempotency' });
schema.index({ user: 1, createdAt: -1, _id: -1 });
export const OrderModel = model<OrderData>('Order', schema);
