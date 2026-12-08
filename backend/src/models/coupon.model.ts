import { Schema, model, Query } from 'mongoose';
import { DiscountType, type CouponData } from '../interfaces/coupon.interface.js';
import { isCanonicalDate, isDiscountUnits, isMoneyCents, isValidCoupon, normalizeCouponCode, validCouponPeriod } from '../helpers/coupon.helper.js';

const couponSchema = new Schema<CouponData>({
  code: {
    type: String, required: true, immutable: true,
    set: normalizeCouponCode, match: /^[A-Z0-9]{3,30}$/,
  },
  description: { type: String, required: true, trim: true, minlength: 1, maxlength: 500 },
  discountType: { type: String, required: true, enum: Object.values(DiscountType) },
  valueUnits: {
    type: Number, required: true, cast: false,
    validate: {
      validator: function(value: number) {
        const type: unknown = this instanceof Query ? this.get('discountType') : this.discountType;
        return isDiscountUnits(type, value);
      },
      message: 'El descuento debe tener unidades enteras representables y compatibles con su tipo.',
    },
  },
  startDate: { type: Date, required: true, validate: isCanonicalDate },
  endDate: {
    type: Date, required: true,
    validate: {
      validator: function(value: Date) {
        const start: unknown = this instanceof Query ? this.get('startDate') : this.startDate;
        return validCouponPeriod(start, value);
      },
      message: 'El fin debe ser posterior al inicio.',
    },
  },
  minimumAmountCents: { type: Number, required: true, default: 0, cast: false, validate: isMoneyCents },
  active: { type: Boolean, required: true, default: true, cast: false },
}, { collection: 'coupons', strict: 'throw' });

// Validación conjunta de documentos, también al usar save() fuera del controlador.
couponSchema.pre('validate', function() {
  if (!isValidCoupon(this)) this.invalidate('valueUnits', 'Los datos completos del cupón no son válidos.');
});

// El código sigue reservado cuando active es false. MongoDB decide la unicidad.
couponSchema.index({ code: 1 }, { unique: true });

export const CouponModel = model<CouponData>('Coupon', couponSchema);
