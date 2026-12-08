import { Schema, model } from 'mongoose';

export const PRODUCT_IMAGES = [
  '/images/home/category-pizza.png',
  '/images/home/category-pasta.png',
  '/images/home/category-burgers.png',
] as const;

export function isAllowedProductImage(value: unknown): value is typeof PRODUCT_IMAGES[number] {
  return typeof value === 'string' && PRODUCT_IMAGES.some(image => image === value);
}

// Trabajar con la representación decimal canónica del Number recibido.
function decimalCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const [mantissa, exponent = '0'] = value.toString().toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const digits = BigInt(whole! + fraction);
  const shift = Number(exponent) - fraction.length + 2;
  let cents: bigint;
  if (shift >= 0) {
    cents = digits * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    if (digits % divisor !== 0n) return null;
    cents = digits / divisor;
  }
  return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function isValidPriceCents(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && decimalCents(value / 100) === value;
}

export function priceToCents(value: unknown): number | null {
  const cents = decimalCents(value);
  return cents !== null && isValidPriceCents(cents) ? cents : null;
}

export function centsToPrice(value: number): number {
  if (!isValidPriceCents(value)) throw new Error('El importe almacenado no tiene una representación monetaria válida.');
  return value / 100;
}

const productSchema = new Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, required: true, trim: true },
  priceCents: {
    type: Number, required: true,
    validate: { validator: isValidPriceCents, message: 'El precio debe ser un importe positivo representable en centavos.' },
  },
  image: {
    type: String, required: true,
    validate: { validator: isAllowedProductImage, message: 'La referencia de imagen no está permitida.' },
  },
  category: { type: Schema.Types.ObjectId, ref: 'Category', required: true },
  available: { type: Boolean, required: true, default: true },
  active: { type: Boolean, required: true, default: true },
  featured: { type: Boolean, required: true, default: false },
}, { collection: 'products', strict: 'throw' });

// Los nombres pueden repetirse. Repetir POST puede crear otro producto.
productSchema.index({ category: 1, active: 1 });

export const ProductModel = model('Product', productSchema);
