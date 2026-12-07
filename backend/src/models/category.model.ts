import { Schema, model } from 'mongoose';

// Restricción temporal: referencias del frontend hasta disponer de gestión de imágenes.
export const CATEGORY_IMAGES = [
  '/images/home/category-burgers.png',
  '/images/home/category-salads.png',
  '/images/home/category-pasta.png',
  '/images/home/category-pizza.png',
  '/images/home/category-breakfast.png',
  '/images/home/category-soups.png',
] as const;

export function isAllowedCategoryImage(value: unknown): value is typeof CATEGORY_IMAGES[number] {
  return typeof value === 'string' && CATEGORY_IMAGES.some(image => image === value);
}

export const CATEGORY_COLLATION = { locale: 'es', strength: 2 } as const;

const categorySchema = new Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, required: true, trim: true },
  image: {
    type: String, required: true,
    validate: { validator: isAllowedCategoryImage, message: 'La referencia de imagen no está permitida.' },
  },
  active: { type: Boolean, required: true, default: true },
}, { collection: 'categories', strict: 'throw' });

// Incluye categorías inactivas. El índice resuelve también creaciones concurrentes.
categorySchema.index({ name: 1 }, { unique: true, collation: CATEGORY_COLLATION });

export const CategoryModel = model('Category', categorySchema);
