import type { Request, Response } from 'express';
import mongoose, { type InferSchemaType, type Types } from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import type { AdminUserDto, AdminUserResult, UpdateAdminUserRequest } from '../interfaces/user.interface.js';
import { isValidTokenVersion, UserModel } from '../models/user.model.js';

type UserRequest = Request<Record<string, string>, AdminUserResult, unknown>;
type UserResponse = Response<AdminUserResult, AuthLocals>;
type UserRecord = InferSchemaType<typeof UserModel.schema> & { _id: Types.ObjectId };
type Search = { $regex: string; $options: 'i' };
interface UserFilter {
  role?: AdminUserDto['role'];
  active?: boolean;
  $or?: ({ firstName: Search } | { lastName: Search } | { email: Search })[];
}
const publicFields = 'firstName lastName email phone role active';
const personalFields = ['firstName', 'lastName', 'phone'] as const;
const collation = { locale: 'es', strength: 2 } as const;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dto(user: UserRecord): AdminUserDto {
  if (!['CLIENT_ROLE', 'ADMIN_ROLE'].includes(user.role) || typeof user.active !== 'boolean' ||
      !['firstName', 'lastName', 'email', 'phone'].every(key => {
        const value: unknown = user[key as keyof UserRecord];
        return typeof value === 'string' && value.trim() !== '';
      })) throw new Error('El registro de usuario no permite construir un DTO válido.');
  // lean() no ejecuta las transformaciones del esquema. Proyectar también la respuesta.
  return { id: user._id.toString(), firstName: user.firstName, lastName: user.lastName,
    email: user.email, phone: user.phone, role: user.role, active: user.active };
}

function unauthorized(response: UserResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
}

function databaseAvailable(response: UserResponse): boolean {
  if (mongoose.connection.readyState === 1) return true;
  response.status(503).json({ ok: false, msg: 'Servicio temporalmente no disponible.' });
  return false;
}

function userError(error: unknown, response: UserResponse): void {
  if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError ||
      error instanceof mongoose.Error.StrictModeError) {
    response.status(400).json({ ok: false, msg: 'Los datos del usuario no son válidos.' });
    return;
  }
  const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError ||
    error instanceof mongoose.mongo.MongoServerSelectionError;
  response.status(unavailable ? 503 : 500).json({
    ok: false, msg: unavailable ? 'Servicio temporalmente no disponible.' : 'No se pudo completar la operación de usuarios.',
  });
}

function noQuery(request: UserRequest, response: UserResponse): boolean {
  if (!Object.keys(request.query).length) return true;
  response.status(400).json({ ok: false, msg: 'La operación no admite parámetros de consulta.' });
  return false;
}

function userId(request: UserRequest, response: UserResponse): string | null {
  const id: unknown = request.params.id;
  if (typeof id === 'string' && /^[a-f\d]{24}$/i.test(id) && mongoose.isObjectIdOrHexString(id)) return id;
  response.status(400).json({ ok: false, msg: 'El identificador de usuario no es válido.' });
  return null;
}

function filters(request: UserRequest): UserFilter | null {
  const query = request.query;
  if (Object.keys(query).some(key => !['q', 'role', 'active'].includes(key)) ||
      Object.values(query).some(value => typeof value !== 'string')) return null;
  const pairs = [...new URLSearchParams(request.originalUrl.split('?')[1] ?? '').entries()];
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length) return null;
  const filter: UserFilter = {};
  if (Object.hasOwn(query, 'q')) {
    const text = (query.q as string).trim();
    if ([...text].length < 1 || [...text].length > 100) return null;
    // Representar NUL con un escape evita un patrón inválido sin cambiar la búsqueda literal.
    const search: Search = { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\0/g, '\\x00'), $options: 'i' };
    filter.$or = [{ firstName: search }, { lastName: search }, { email: search }];
  }
  if (Object.hasOwn(query, 'role')) {
    if (query.role !== 'CLIENT_ROLE' && query.role !== 'ADMIN_ROLE') return null;
    filter.role = query.role;
  }
  if (Object.hasOwn(query, 'active')) {
    if (query.active !== 'true' && query.active !== 'false') return null;
    filter.active = query.active === 'true';
  }
  return filter;
}

function changesFor(body: unknown): UpdateAdminUserRequest | null {
  if (!object(body) || !Object.keys(body).length ||
      Object.keys(body).some(key => ![...personalFields, 'active'].includes(key))) return null;
  const changes: UpdateAdminUserRequest = {};
  for (const field of personalFields) if (Object.hasOwn(body, field)) {
    const value = body[field];
    if (typeof value !== 'string' || !value.trim()) return null;
    changes[field] = value.trim();
  }
  if (Object.hasOwn(body, 'active')) {
    if (typeof body.active !== 'boolean') return null;
    changes.active = body.active;
  }
  return changes;
}

async function mayWrite(response: UserResponse): Promise<boolean> {
  const id = response.locals.authUser?.id;
  const version = response.locals.authTokenVersion;
  if (typeof id !== 'string' || !mongoose.isObjectIdOrHexString(id) || !isValidTokenVersion(version)) {
    unauthorized(response); return false;
  }
  if (!databaseAvailable(response)) return false;
  // Segunda lectura cercana a la escritura, no una transacción entre dos usuarios.
  const user = await UserModel.findById(id).select('active role +tokenVersion').lean();
  if (!user || user.active !== true || !isValidTokenVersion(user.tokenVersion) || user.tokenVersion !== version) {
    unauthorized(response); return false;
  }
  if (user.role !== 'ADMIN_ROLE') {
    response.status(403).json({ ok: false, msg: 'Se requieren permisos de administrador.' }); return false;
  }
  return true;
}

export async function getAdminUsers(request: UserRequest, response: UserResponse): Promise<void> {
  const filter = filters(request);
  if (!filter) { response.status(400).json({ ok: false, msg: 'Los filtros de usuarios no son válidos.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    const users = await UserModel.find(filter).select(publicFields).collation(collation)
      .sort({ lastName: 1, firstName: 1, _id: 1 }).lean();
    response.status(200).json({ ok: true, users: users.map(dto) });
  } catch (error: unknown) { userError(error, response); }
}

export async function getAdminUserById(request: UserRequest, response: UserResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = userId(request, response);
  if (!id || !databaseAvailable(response)) return;
  try {
    const user = await UserModel.findById(id).select(publicFields).lean();
    if (!user) { response.status(404).json({ ok: false, msg: 'Usuario no encontrado.' }); return; }
    response.status(200).json({ ok: true, user: dto(user) });
  } catch (error: unknown) { userError(error, response); }
}

function writable(user: UserRecord | null, response: UserResponse): user is UserRecord {
  if (!user) { response.status(404).json({ ok: false, msg: 'Usuario no encontrado.' }); return false; }
  if (user.role !== 'CLIENT_ROLE') {
    response.status(403).json({ ok: false, msg: 'Las cuentas administradoras son de solo lectura en este módulo.' }); return false;
  }
  if (!isValidTokenVersion(user.tokenVersion) || typeof user.active !== 'boolean') {
    conflict(response); return false;
  }
  return true;
}

function conflict(response: UserResponse): void {
  response.status(409).json({ ok: false, msg: 'La cuenta cambió o su versión no permite la operación. Comprueba nuevamente sus datos.' });
}

async function writeUser(request: UserRequest, response: UserResponse, deactivate: boolean): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = userId(request, response);
  if (!id) return;
  const changes = deactivate ? { active: false } : changesFor(request.body);
  if (!changes || (deactivate && request.body !== undefined)) {
    response.status(400).json({ ok: false, msg: 'Los datos de la operación no son válidos.' }); return;
  }
  if (!databaseAvailable(response)) return;
  try {
    const observed = await UserModel.findById(id).select(publicFields + ' +tokenVersion').lean();
    if (!writable(observed, response)) return;
    const revokes = observed.active && changes.active === false;
    // $inc no ejecuta validadores de actualización. No redondear ni aplicar defaults.
    if (revokes && observed.tokenVersion === Number.MAX_SAFE_INTEGER) { conflict(response); return; }
    if (!await mayWrite(response)) return;
    // Comprobar el estado leído evita perder ediciones concurrentes durante esta operación.
    // No detecta un formulario antiguo si el cliente no envía una precondición propia.
    const filter = { _id: observed._id, role: 'CLIENT_ROLE' as const, active: observed.active, tokenVersion: observed.tokenVersion,
      firstName: observed.firstName, lastName: observed.lastName, phone: observed.phone, email: observed.email };
    const updated = await UserModel.findOneAndUpdate(filter, {
      $set: changes, ...(revokes ? { $inc: { tokenVersion: 1 } } : {}),
    }, { returnDocument: 'after', runValidators: true, upsert: false }).select(publicFields).lean();
    const message = deactivate ? 'Usuario desactivado correctamente.' : 'Usuario actualizado correctamente.';
    if (updated) { response.status(200).json({ ok: true, msg: message, user: dto(updated) }); return; }

    // Clasificar sin reintentar: otra petición pudo completar la misma desactivación.
    const current = await UserModel.findById(id).select(publicFields + ' +tokenVersion').lean();
    if (!writable(current, response)) return;
    const sameDeactivation = revokes && current.active === false && current.tokenVersion === observed.tokenVersion + 1 &&
      current.email === observed.email && personalFields.every(field => current[field] === (changes[field] ?? observed[field]));
    if (sameDeactivation) { response.status(200).json({ ok: true, msg: message, user: dto(current) }); return; }
    conflict(response);
  } catch (error: unknown) { userError(error, response); }
}

export async function updateUser(request: UserRequest, response: UserResponse): Promise<void> {
  await writeUser(request, response, false);
}

export async function deactivateUser(request: UserRequest, response: UserResponse): Promise<void> {
  await writeUser(request, response, true);
}
