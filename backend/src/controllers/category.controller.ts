import type { Request, Response } from 'express';
import mongoose, { type InferSchemaType, type Types } from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import type { CategoryDto, CategoryResult, UpdateCategoryRequest } from '../interfaces/category.interface.js';
import { CategoryModel, CATEGORY_COLLATION, isAllowedCategoryImage } from '../models/category.model.js';
import { isValidTokenVersion, UserModel } from '../models/user.model.js';

type CategoryRequest = Request<Record<string, string>, CategoryResult, unknown>;
type CategoryResponse = Response<CategoryResult, AuthLocals>;
type CategoryRecord = InferSchemaType<typeof CategoryModel.schema> & { _id: Types.ObjectId };
const fields = ['name', 'description', 'image', 'active'] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dto(category: CategoryRecord): CategoryDto {
  return {
    id: category._id.toString(), name: category.name, description: category.description,
    image: category.image, active: category.active,
  };
}

function unauthorized(response: CategoryResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
}

function databaseAvailable(response: CategoryResponse): boolean {
  if (mongoose.connection.readyState === 1) return true;
  response.status(503).json({ ok: false, msg: 'Servicio temporalmente no disponible.' });
  return false;
}

function categoryError(error: unknown, response: CategoryResponse): void {
  if (isObject(error) && error.code === 11000) {
    response.status(409).json({ ok: false, msg: 'Ya existe una categoría con ese nombre, incluso si está inactiva.' });
  } else if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError ||
      error instanceof mongoose.Error.StrictModeError) {
    response.status(400).json({ ok: false, msg: 'Los datos de la categoría no son válidos.' });
  } else {
    const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError ||
      error instanceof mongoose.mongo.MongoServerSelectionError;
    response.status(unavailable ? 503 : 500).json({
      ok: false, msg: unavailable ? 'Servicio temporalmente no disponible.' : 'No se pudo completar la operación de categorías.',
    });
  }
}

function validId(request: CategoryRequest, response: CategoryResponse): string | null {
  const id: unknown = request.params.id;
  if (typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) && mongoose.isObjectIdOrHexString(id)) return id;
  response.status(400).json({ ok: false, msg: 'El identificador de categoría no es válido.' });
  return null;
}

function noQuery(request: CategoryRequest, response: CategoryResponse): boolean {
  if (Object.keys(request.query).length === 0) return true;
  response.status(400).json({ ok: false, msg: 'La operación no admite parámetros de consulta.' });
  return false;
}

function validatedChanges(body: unknown, create: boolean): UpdateCategoryRequest | null {
  if (!isObject(body)) return null;
  const keys = Object.keys(body);
  if (!keys.length || keys.some(key => !fields.some(field => field === key)) ||
      (create && ['name', 'description', 'image'].some(field => !Object.hasOwn(body, field)))) return null;

  const changes: UpdateCategoryRequest = {};
  for (const field of ['name', 'description'] as const) {
    if (!Object.hasOwn(body, field)) continue;
    const value = body[field];
    if (typeof value !== 'string' || !value.trim()) return null;
    changes[field] = value.trim();
  }
  if (Object.hasOwn(body, 'image')) {
    if (!isAllowedCategoryImage(body.image)) return null;
    changes.image = body.image;
  }
  if (Object.hasOwn(body, 'active')) {
    if (typeof body.active !== 'boolean') return null;
    changes.active = body.active;
  }
  return changes;
}

async function mayWrite(response: CategoryResponse): Promise<boolean> {
  const id = response.locals.authUser?.id;
  const version = response.locals.authTokenVersion;
  if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id) || !isValidTokenVersion(version)) {
    unauthorized(response); return false;
  }
  if (!databaseAvailable(response)) return false;
  // Segunda lectura cercana a la escritura. Reduce la ventana de autorización;
  // no proporciona atomicidad entre los documentos de users y categories.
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

export async function getCategories(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  if (!noQuery(request, response) || !databaseAvailable(response)) return;
  try {
    // Orden determinista: nombre con collation española; _id resuelve empates.
    const categories = await CategoryModel.find({ active: true }).collation(CATEGORY_COLLATION).sort({ name: 1, _id: 1 }).lean();
    response.status(200).json({ ok: true, categories: categories.map(dto) });
  } catch (error: unknown) { categoryError(error, response); }
}

export async function getAdminCategories(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  const query = request.query;
  const keys = Object.keys(query);
  if (keys.some(key => key !== 'active') || (keys.length && (typeof query.active !== 'string' ||
      !['true', 'false'].includes(query.active)))) {
    response.status(400).json({ ok: false, msg: 'Solo se admite un parámetro active con valor true o false.' });
    return;
  }
  const filter: { active?: boolean } = {};
  if (typeof query.active === 'string') filter.active = query.active === 'true';
  if (!databaseAvailable(response)) return;
  try {
    const categories = await CategoryModel.find(filter).collation(CATEGORY_COLLATION).sort({ name: 1, _id: 1 }).lean();
    response.status(200).json({ ok: true, categories: categories.map(dto) });
  } catch (error: unknown) { categoryError(error, response); }
}

async function getCategory(request: CategoryRequest, response: CategoryResponse, publicOnly: boolean): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = validId(request, response);
  if (!id || !databaseAvailable(response)) return;
  try {
    const category = publicOnly ? await CategoryModel.findOne({ _id: id, active: true }).lean() :
      await CategoryModel.findById(id).lean();
    if (!category) { response.status(404).json({ ok: false, msg: 'Categoría no encontrada.' }); return; }
    response.status(200).json({ ok: true, category: dto(category) });
  } catch (error: unknown) { categoryError(error, response); }
}

export async function getPublicCategoryById(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  await getCategory(request, response, true);
}

export async function getAdminCategoryById(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  await getCategory(request, response, false);
}

export async function createCategory(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const changes = validatedChanges(request.body, true);
  if (!changes) { response.status(400).json({ ok: false, msg: 'Los datos de la categoría no son válidos.' }); return; }
  try {
    if (!await mayWrite(response)) return;
    const category = new CategoryModel({
      name: changes.name, description: changes.description, image: changes.image, active: changes.active ?? true,
    });
    await category.save();
    response.status(201).json({ ok: true, msg: 'Categoría creada correctamente.', category: dto(category) });
  } catch (error: unknown) { categoryError(error, response); }
}

async function writeCategory(request: CategoryRequest, response: CategoryResponse, deactivate: boolean): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = validId(request, response);
  if (!id) return;
  // DELETE no acepta cuerpos ni campos: su única modificación posible es active:false.
  const changes = deactivate ? { active: false } : validatedChanges(request.body, false);
  if ((deactivate && request.body !== undefined) || !changes) {
    response.status(400).json({ ok: false, msg: 'Los datos de la operación no son válidos.' }); return;
  }
  try {
    if (!await mayWrite(response)) return;
    const category = await CategoryModel.findOneAndUpdate({ _id: id }, { $set: changes }, {
      returnDocument: 'after', runValidators: true, upsert: false,
    }).lean();
    if (!category) { response.status(404).json({ ok: false, msg: 'Categoría no encontrada.' }); return; }
    response.status(200).json({
      ok: true, msg: deactivate ? 'Categoría desactivada correctamente.' : 'Categoría actualizada correctamente.', category: dto(category),
    });
  } catch (error: unknown) { categoryError(error, response); }
}

export async function updateCategory(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  await writeCategory(request, response, false);
}

export async function deactivateCategory(request: CategoryRequest, response: CategoryResponse): Promise<void> {
  await writeCategory(request, response, true);
}
