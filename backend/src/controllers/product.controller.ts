import type { Request, Response } from 'express';
import mongoose, { type InferSchemaType, Types } from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import type { ProductDto, ProductResult } from '../interfaces/product.interface.js';
import { ProductModel, priceToCents, centsToPrice, isAllowedProductImage } from '../models/product.model.js';
import { CategoryModel, CATEGORY_COLLATION } from '../models/category.model.js';
import { UserModel, isValidTokenVersion } from '../models/user.model.js';

type ProductRequest = Request<Record<string, string>, ProductResult, unknown>;
type ProductResponse = Response<ProductResult, AuthLocals>;
type StoredProduct = InferSchemaType<typeof ProductModel.schema> & { _id: Types.ObjectId };
type ProductChanges = Partial<Pick<StoredProduct, 'name' | 'description' | 'priceCents' | 'image' | 'category' | 'available' | 'active' | 'featured'>>;
interface ProductFilter { category?: Types.ObjectId; active?: boolean; available?: boolean; }
const fields = ['name', 'description', 'price', 'image', 'categoryId', 'available', 'active', 'featured'];

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value) && mongoose.isObjectIdOrHexString(value);
}

function dto(product: StoredProduct): ProductDto {
  return {
    id: product._id.toString(), name: product.name, description: product.description,
    price: centsToPrice(product.priceCents), image: product.image, categoryId: product.category.toString(),
    available: product.available, active: product.active, featured: product.featured,
  };
}

function unauthorized(response: ProductResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
}

function databaseAvailable(response: ProductResponse): boolean {
  if (mongoose.connection.readyState === 1) return true;
  response.status(503).json({ ok: false, msg: 'Servicio temporalmente no disponible.' });
  return false;
}

function productError(error: unknown, response: ProductResponse): void {
  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError || error instanceof mongoose.Error.StrictModeError) {
    response.status(400).json({ ok: false, msg: 'Los datos del producto no son válidos.' });
    return;
  }
  const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError ||
    error instanceof mongoose.mongo.MongoServerSelectionError;
  response.status(unavailable ? 503 : 500).json({
    ok: false, msg: unavailable ? 'Servicio temporalmente no disponible.' : 'No se pudo completar la operación de productos.',
  });
}

function noQuery(request: ProductRequest, response: ProductResponse): boolean {
  if (Object.keys(request.query).length === 0) return true;
  response.status(400).json({ ok: false, msg: 'La operación no admite parámetros de consulta.' });
  return false;
}

function productId(request: ProductRequest, response: ProductResponse): string | null {
  if (validObjectId(request.params.id)) return request.params.id;
  response.status(400).json({ ok: false, msg: 'El identificador de producto no es válido.' });
  return null;
}

function filters(query: ProductRequest['query'], admin: boolean): ProductFilter | null {
  const allowed = admin ? ['category', 'active', 'available'] : ['category'];
  if (Object.keys(query).some(key => !allowed.includes(key))) return null;
  const filter: ProductFilter = {};
  if (Object.hasOwn(query, 'category')) {
    if (!validObjectId(query.category)) return null;
    filter.category = new Types.ObjectId(query.category);
  }
  for (const key of ['active', 'available'] as const) if (Object.hasOwn(query, key)) {
    const value = query[key];
    if (typeof value !== 'string' || !['true', 'false'].includes(value)) return null;
    filter[key] = value === 'true';
  }
  return filter;
}

function validatedChanges(body: unknown, create: boolean): ProductChanges | null {
  if (!object(body) || !Object.keys(body).length || Object.keys(body).some(key => !fields.includes(key)) ||
      (create && fields.slice(0, 5).some(key => !Object.hasOwn(body, key)))) return null;
  const changes: ProductChanges = {};
  for (const key of ['name', 'description'] as const) if (Object.hasOwn(body, key)) {
    const value = body[key];
    if (typeof value !== 'string' || !value.trim()) return null;
    changes[key] = value.trim();
  }
  if (Object.hasOwn(body, 'price')) {
    const cents = priceToCents(body.price);
    if (cents === null) return null;
    changes.priceCents = cents;
  }
  if (Object.hasOwn(body, 'image')) {
    if (!isAllowedProductImage(body.image)) return null;
    changes.image = body.image;
  }
  if (Object.hasOwn(body, 'categoryId')) {
    if (!validObjectId(body.categoryId)) return null;
    changes.category = new Types.ObjectId(body.categoryId);
  }
  for (const key of ['available', 'active', 'featured'] as const) if (Object.hasOwn(body, key)) {
    if (typeof body[key] !== 'boolean') return null;
    changes[key] = body[key];
  }
  return changes;
}

async function mayWrite(response: ProductResponse): Promise<boolean> {
  const id = response.locals.authUser?.id;
  const version = response.locals.authTokenVersion;
  if (!validObjectId(id) || !isValidTokenVersion(version)) { unauthorized(response); return false; }
  if (!databaseAvailable(response)) return false;
  const user = await UserModel.findById(id).select('active role +tokenVersion').lean();
  if (!user || user.active !== true || !isValidTokenVersion(user.tokenVersion) || user.tokenVersion !== version) {
    unauthorized(response); return false;
  }
  if (user.role !== 'ADMIN_ROLE') {
    response.status(403).json({ ok: false, msg: 'Se requieren permisos de administrador.' });
    return false;
  }
  return true;
}

async function categoryAllowed(id: Types.ObjectId, assignment: boolean, response: ProductResponse): Promise<boolean> {
  const category = await CategoryModel.findById(id).select('active').lean();
  if (!category) {
    response.status(400).json({ ok: false, msg: 'La categoría referenciada no existe. Selecciona una categoría válida.' });
    return false;
  }
  if (assignment && category.active !== true) {
    response.status(409).json({ ok: false, msg: 'La categoría está inactiva y no admite nuevas asignaciones.' });
    return false;
  }
  return true;
}

export async function getProducts(request: ProductRequest, response: ProductResponse): Promise<void> {
  const filter = filters(request.query, false);
  if (!filter) { response.status(400).json({ ok: false, msg: 'El filtro público de productos no es válido.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    const categories = await CategoryModel.find({ active: true, ...(filter.category ? { _id: filter.category } : {}) }).select('_id').lean();
    const products = categories.length ? await ProductModel.find({ active: true, category: { $in: categories.map(category => category._id) } })
      .collation(CATEGORY_COLLATION).sort({ name: 1, _id: 1 }).lean() : [];
    response.status(200).json({ ok: true, products: products.map(dto) });
  } catch (error: unknown) { productError(error, response); }
}

export async function getAdminProducts(request: ProductRequest, response: ProductResponse): Promise<void> {
  const filter = filters(request.query, true);
  if (!filter) { response.status(400).json({ ok: false, msg: 'Los filtros administrativos de productos no son válidos.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    // Orden determinista: nombre con collation española y _id como desempate.
    const products = await ProductModel.find(filter).collation(CATEGORY_COLLATION).sort({ name: 1, _id: 1 }).lean();
    response.status(200).json({ ok: true, products: products.map(dto) });
  } catch (error: unknown) { productError(error, response); }
}

async function getProduct(request: ProductRequest, response: ProductResponse, publicOnly: boolean): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = productId(request, response);
  if (!id || !databaseAvailable(response)) return;
  try {
    const product = publicOnly ? await ProductModel.findOne({ _id: id, active: true }).lean() : await ProductModel.findById(id).lean();
    if (!product || (publicOnly && !await CategoryModel.exists({ _id: product.category, active: true }))) {
      response.status(404).json({ ok: false, msg: 'Producto no encontrado.' }); return;
    }
    response.status(200).json({ ok: true, product: dto(product) });
  } catch (error: unknown) { productError(error, response); }
}

export async function getPublicProductById(request: ProductRequest, response: ProductResponse): Promise<void> {
  await getProduct(request, response, true);
}

export async function getAdminProductById(request: ProductRequest, response: ProductResponse): Promise<void> {
  await getProduct(request, response, false);
}

export async function createProduct(request: ProductRequest, response: ProductResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const changes = validatedChanges(request.body, true);
  if (!changes?.category) { response.status(400).json({ ok: false, msg: 'Los datos del producto no son válidos.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    if (!await categoryAllowed(changes.category, true, response) || !await mayWrite(response) ||
        !await categoryAllowed(changes.category, true, response)) return;
    // Comprobaciones próximas a save, sin atomicidad global entre las colecciones.
    const product = new ProductModel({
      name: changes.name, description: changes.description, priceCents: changes.priceCents,
      image: changes.image, category: changes.category,
      available: changes.available ?? true, active: changes.active ?? true, featured: changes.featured ?? false,
    });
    await product.save();
    response.status(201).json({ ok: true, msg: 'Producto creado correctamente.', product: dto(product) });
  } catch (error: unknown) { productError(error, response); }
}

export async function updateProduct(request: ProductRequest, response: ProductResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = productId(request, response);
  if (!id) return;
  const changes = validatedChanges(request.body, false);
  if (!changes) { response.status(400).json({ ok: false, msg: 'Los datos del producto no son válidos.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    const current = await ProductModel.findById(id).select('category').lean();
    if (!current) { response.status(404).json({ ok: false, msg: 'Producto no encontrado.' }); return; }
    const target = changes.category ?? current.category;
    const assignment = !target.equals(current.category);
    if (!await categoryAllowed(target, assignment, response) || !await mayWrite(response) ||
        !await categoryAllowed(target, assignment, response)) return;
    // No usar la política de una relación anterior si hubo una reasignación concurrente.
    // La condición protege este documento; no es una transacción entre colecciones.
    const product = await ProductModel.findOneAndUpdate({ _id: id, category: current.category }, { $set: changes }, {
      returnDocument: 'after', runValidators: true, upsert: false,
    }).lean();
    if (!product) {
      const exists = await ProductModel.exists({ _id: id });
      response.status(exists ? 409 : 404).json({ ok: false, msg: exists ?
        'La categoría del producto cambió durante la operación. Consulta el producto e inténtalo nuevamente.' : 'Producto no encontrado.' });
      return;
    }
    response.status(200).json({ ok: true, msg: 'Producto actualizado correctamente.', product: dto(product) });
  } catch (error: unknown) { productError(error, response); }
}

export async function deactivateProduct(request: ProductRequest, response: ProductResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = productId(request, response);
  if (!id) return;
  if (request.body !== undefined) { response.status(400).json({ ok: false, msg: 'La desactivación no admite un cuerpo de solicitud.' }); return; }
  try {
    if (!await mayWrite(response)) return;
    const product = await ProductModel.findOneAndUpdate({ _id: id }, { $set: { active: false } }, {
      returnDocument: 'after', runValidators: true, upsert: false,
    }).lean();
    if (!product) { response.status(404).json({ ok: false, msg: 'Producto no encontrado.' }); return; }
    response.status(200).json({ ok: true, msg: 'Producto desactivado correctamente.', product: dto(product) });
  } catch (error: unknown) { productError(error, response); }
}
