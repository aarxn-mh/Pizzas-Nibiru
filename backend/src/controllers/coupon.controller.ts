import type { Request, Response } from 'express';
import mongoose, { type Types } from 'mongoose';
import { DiscountType, type CouponData, type CouponDto, type CouponResult, type CouponStatus } from '../interfaces/coupon.interface.js';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import { couponStatus, discountUnitsToValue, discountValueToUnits, isDiscountType, isValidCoupon,
  minimumAmountToCents, moneyCentsToAmount, normalizeCouponCode, parseCanonicalDate } from '../helpers/coupon.helper.js';
import { CouponModel } from '../models/coupon.model.js';
import { isValidTokenVersion, UserModel } from '../models/user.model.js';

type CouponRequest = Request<Record<string, string>, CouponResult, unknown>;
type CouponResponse = Response<CouponResult, AuthLocals>;
type CouponRecord = CouponData & { _id: Types.ObjectId };
interface Changes {
  code?: string; description?: string; discountType?: DiscountType; value?: number;
  startDate?: Date; endDate?: Date; minimumAmountCents?: number; active?: boolean;
}
type Search = { $regex: string; $options: 'i' };
interface CouponFilter {
  discountType?: DiscountType; active?: boolean;
  startDate?: { $gt?: Date; $lte?: Date }; endDate?: { $gt?: Date; $lte?: Date };
  $or?: ({ code: Search } | { description: Search })[];
  $and?: CouponFilter[];
}
const storedFields = 'code description discountType valueUnits startDate endDate minimumAmountCents active';
const statuses: CouponStatus[] = ['INACTIVE', 'SCHEDULED', 'EXPIRED', 'CURRENT'];
const createFields = ['code', 'description', 'discountType', 'value', 'startDate', 'endDate', 'minimumAmount', 'active'];

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dto(coupon: CouponRecord, now: Date): CouponDto {
  if (!isValidCoupon(coupon)) throw new Error('El registro no permite construir un DTO de cupón válido.');
  return { id: coupon._id.toString(), code: coupon.code, description: coupon.description,
    discountType: coupon.discountType, value: discountUnitsToValue(coupon.discountType, coupon.valueUnits),
    startDate: coupon.startDate.toISOString(), endDate: coupon.endDate.toISOString(),
    minimumAmount: moneyCentsToAmount(coupon.minimumAmountCents), active: coupon.active, status: couponStatus(coupon, now) };
}

function unauthorized(response: CouponResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
}

function databaseAvailable(response: CouponResponse): boolean {
  if (mongoose.connection.readyState === 1) return true;
  response.status(503).json({ ok: false, msg: 'Servicio temporalmente no disponible.' });
  return false;
}

function couponError(error: unknown, response: CouponResponse): void {
  if (object(error) && error.code === 11000) {
    response.status(409).json({ ok: false, msg: 'El código ya está reservado, incluso si el cupón está inactivo.' });
  } else if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError ||
      error instanceof mongoose.Error.StrictModeError) {
    response.status(400).json({ ok: false, msg: 'Los datos del cupón no son válidos.' });
  } else {
    const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError ||
      error instanceof mongoose.mongo.MongoServerSelectionError;
    response.status(unavailable ? 503 : 500).json({ ok: false,
      msg: unavailable ? 'Servicio temporalmente no disponible.' : 'No se pudo completar la operación de cupones.' });
  }
}

function noQuery(request: CouponRequest, response: CouponResponse): boolean {
  if (!Object.keys(request.query).length) return true;
  response.status(400).json({ ok: false, msg: 'La operación no admite parámetros de consulta.' });
  return false;
}

function couponId(request: CouponRequest, response: CouponResponse): string | null {
  const id: unknown = request.params.id;
  if (typeof id === 'string' && /^[a-f\d]{24}$/i.test(id) && mongoose.isObjectIdOrHexString(id)) return id;
  response.status(400).json({ ok: false, msg: 'El identificador de cupón no es válido.' });
  return null;
}

function filters(request: CouponRequest, now: Date): CouponFilter | null {
  const query = request.query;
  const allowed = ['q', 'discountType', 'active', 'status'];
  if (Object.keys(query).some(key => !allowed.includes(key)) || Object.values(query).some(value => typeof value !== 'string')) return null;
  const question = request.originalUrl.indexOf('?');
  const pairs = [...new URLSearchParams(question < 0 ? '' : request.originalUrl.slice(question + 1)).entries()];
  if (new Set(pairs.map(([key]) => key)).size !== pairs.length || pairs.some(([key]) => !allowed.includes(key))) return null;
  const filter: CouponFilter = {};
  if (Object.hasOwn(query, 'q')) {
    const text = (query.q as string).trim();
    if ([...text].length < 1 || [...text].length > 100) return null;
    const search: Search = { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\0/g, '\\x00'), $options: 'i' };
    filter.$or = [{ code: search }, { description: search }];
  }
  if (Object.hasOwn(query, 'discountType')) {
    if (!isDiscountType(query.discountType)) return null;
    filter.discountType = query.discountType;
  }
  if (Object.hasOwn(query, 'active')) {
    if (query.active !== 'true' && query.active !== 'false') return null;
    filter.active = query.active === 'true';
  }
  if (Object.hasOwn(query, 'status')) {
    if (!statuses.includes(query.status as CouponStatus)) return null;
    // AND separado: active=false y status=CURRENT debe devolver [], no sobrescribir active.
    const temporal: CouponFilter = query.status === 'INACTIVE' ? { active: false } : { active: true };
    if (query.status === 'SCHEDULED') temporal.startDate = { $gt: now };
    if (query.status === 'EXPIRED') temporal.endDate = { $lte: now };
    if (query.status === 'CURRENT') { temporal.startDate = { $lte: now }; temporal.endDate = { $gt: now }; }
    filter.$and = [temporal];
  }
  return filter;
}

function changesFor(body: unknown, create: boolean): Changes | null {
  if (!object(body)) return null;
  const allowed = create ? createFields : createFields.filter(key => key !== 'code');
  if (!Object.keys(body).length || Object.keys(body).some(key => !allowed.includes(key)) ||
      (create && createFields.slice(0, 6).some(key => !Object.hasOwn(body, key)))) return null;
  const changes: Changes = {};
  if (Object.hasOwn(body, 'code')) {
    const code = normalizeCouponCode(body.code);
    if (!code) return null;
    changes.code = code;
  }
  if (Object.hasOwn(body, 'description')) {
    if (typeof body.description !== 'string' || !body.description.trim() || body.description.trim().length > 500) return null;
    changes.description = body.description.trim();
  }
  if (Object.hasOwn(body, 'discountType')) {
    if (!isDiscountType(body.discountType)) return null;
    changes.discountType = body.discountType;
  }
  if (Object.hasOwn(body, 'value')) {
    // El límite porcentual se comprueba después de combinar con el tipo actual.
    if (discountValueToUnits(DiscountType.FIXED_AMOUNT, body.value) === null) return null;
    changes.value = body.value as number;
  }
  for (const field of ['startDate', 'endDate'] as const) if (Object.hasOwn(body, field)) {
    const date = parseCanonicalDate(body[field]);
    if (!date) return null;
    changes[field] = date;
  }
  if (Object.hasOwn(body, 'minimumAmount')) {
    const cents = minimumAmountToCents(body.minimumAmount);
    if (cents === null) return null;
    changes.minimumAmountCents = cents;
  }
  if (Object.hasOwn(body, 'active')) {
    if (typeof body.active !== 'boolean') return null;
    changes.active = body.active;
  }
  return changes;
}

function combined(current: CouponData | null, changes: Changes): CouponData | null {
  const type = changes.discountType ?? current?.discountType;
  if (!isDiscountType(type) || (current && type !== current.discountType && changes.value === undefined)) return null;
  const units = changes.value === undefined ? current?.valueUnits : discountValueToUnits(type, changes.value);
  if (units === null || units === undefined) return null;
  const candidate: CouponData = {
    code: changes.code ?? current?.code ?? '', description: changes.description ?? current?.description ?? '',
    discountType: type, valueUnits: units,
    startDate: changes.startDate ?? current?.startDate ?? new Date(NaN),
    endDate: changes.endDate ?? current?.endDate ?? new Date(NaN),
    minimumAmountCents: changes.minimumAmountCents ?? current?.minimumAmountCents ?? 0,
    active: changes.active ?? current?.active ?? true,
  };
  return isValidCoupon(candidate) ? candidate : null;
}

async function mayWrite(response: CouponResponse): Promise<boolean> {
  const id = response.locals.authUser?.id, version = response.locals.authTokenVersion;
  if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id) || !isValidTokenVersion(version)) {
    unauthorized(response); return false;
  }
  if (!databaseAvailable(response)) return false;
  // Segunda lectura cercana a la escritura. No es una transacción atómica entre
  // users y coupons: conserva la misma garantía y limitación de los CRUD actuales.
  const user = await UserModel.findById(id).select('active role +tokenVersion').lean();
  if (!user || user.active !== true || !isValidTokenVersion(user.tokenVersion) || user.tokenVersion !== version) {
    unauthorized(response); return false;
  }
  if (user.role !== 'ADMIN_ROLE') {
    response.status(403).json({ ok: false, msg: 'Se requieren permisos de administrador.' }); return false;
  }
  return true;
}

export async function getAdminCoupons(request: CouponRequest, response: CouponResponse): Promise<void> {
  const now = new Date(), filter = filters(request, now);
  if (!filter) { response.status(400).json({ ok: false, msg: 'Los filtros de cupones no son válidos.' }); return; }
  if (!databaseAvailable(response)) return;
  try {
    const coupons = await CouponModel.find(filter).select(storedFields).sort({ code: 1, _id: 1 }).lean();
    response.status(200).json({ ok: true, coupons: coupons.map(coupon => dto(coupon, now)), evaluatedAt: now.toISOString() });
  } catch (error: unknown) { couponError(error, response); }
}

export async function getAdminCouponById(request: CouponRequest, response: CouponResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = couponId(request, response);
  if (!id || !databaseAvailable(response)) return;
  try {
    const coupon = await CouponModel.findById(id).select(storedFields).lean();
    if (!coupon) { response.status(404).json({ ok: false, msg: 'Cupón no encontrado.' }); return; }
    const now = new Date();
    response.status(200).json({ ok: true, coupon: dto(coupon, now), evaluatedAt: now.toISOString() });
  } catch (error: unknown) { couponError(error, response); }
}

export async function createCoupon(request: CouponRequest, response: CouponResponse): Promise<void> {
  if (!noQuery(request, response)) return;
  const changes = changesFor(request.body, true), data = changes ? combined(null, changes) : null;
  if (!data) { response.status(400).json({ ok: false, msg: 'Los datos del cupón no son válidos.' }); return; }
  try {
    if (!await mayWrite(response)) return;
    const coupon = new CouponModel(data);
    await coupon.save();
    const now = new Date();
    response.status(201).json({ ok: true, msg: 'Cupón creado correctamente.', coupon: dto(coupon, now), evaluatedAt: now.toISOString() });
  } catch (error: unknown) { couponError(error, response); }
}

function conflict(response: CouponResponse): void {
  response.status(409).json({ ok: false, msg: 'El cupón cambió durante la operación. Consulta sus datos antes de intentarlo nuevamente.' });
}

function sameExceptActive(a: CouponData, b: CouponData): boolean {
  return a.code === b.code && a.description === b.description && a.discountType === b.discountType &&
    a.valueUnits === b.valueUnits && a.minimumAmountCents === b.minimumAmountCents &&
    a.startDate.getTime() === b.startDate.getTime() && a.endDate.getTime() === b.endDate.getTime();
}

async function writeCoupon(request: CouponRequest, response: CouponResponse, deactivate: boolean): Promise<void> {
  if (!noQuery(request, response)) return;
  const id = couponId(request, response);
  if (!id) return;
  const changes: Changes | null = deactivate ? { active: false } : changesFor(request.body, false);
  if (!changes || (deactivate && request.body !== undefined)) {
    response.status(400).json({ ok: false, msg: 'Los datos de la operación no son válidos.' }); return;
  }
  if (!databaseAvailable(response)) return;
  try {
    const observed = await CouponModel.findById(id).select(storedFields).lean();
    if (!observed) { response.status(404).json({ ok: false, msg: 'Cupón no encontrado.' }); return; }
    if (!isValidCoupon(observed)) throw new Error('El registro almacenado no es válido.');
    const data = combined(observed, changes);
    if (!data) { response.status(400).json({ ok: false, msg: 'Los cambios no forman un cupón válido.' }); return; }
    // Validar el documento completo antes de los validadores parciales de Mongoose.
    await new CouponModel(data).validate();
    if (!await mayWrite(response)) return;
    const filter = { _id: observed._id, code: observed.code, description: observed.description,
      discountType: observed.discountType, valueUnits: observed.valueUnits, startDate: observed.startDate,
      endDate: observed.endDate, minimumAmountCents: observed.minimumAmountCents, active: observed.active };
    const { code: _code, ...mutable } = data;
    // La condición protege cambios entre esta lectura y escritura; no detecta un
    // formulario antiguo que no envíe una precondición propia. No reintentar.
    const updated = await CouponModel.findOneAndUpdate(filter, { $set: deactivate ? { active: false } : mutable }, {
      returnDocument: 'after', runValidators: true, upsert: false,
    }).select(storedFields).lean();
    const message = deactivate ? 'Cupón desactivado correctamente.' : 'Cupón actualizado correctamente.';
    if (updated) {
      const now = new Date();
      response.status(200).json({ ok: true, msg: message, coupon: dto(updated, now), evaluatedAt: now.toISOString() }); return;
    }
    const current = await CouponModel.findById(id).select(storedFields).lean();
    if (!current) { response.status(404).json({ ok: false, msg: 'Cupón no encontrado.' }); return; }
    if (deactivate && isValidCoupon(current) && current.active === false && sameExceptActive(observed, current)) {
      const now = new Date();
      response.status(200).json({ ok: true, msg: message, coupon: dto(current, now), evaluatedAt: now.toISOString() }); return;
    }
    conflict(response);
  } catch (error: unknown) { couponError(error, response); }
}

export async function updateCoupon(request: CouponRequest, response: CouponResponse): Promise<void> {
  await writeCoupon(request, response, false);
}

export async function deactivateCoupon(request: CouponRequest, response: CouponResponse): Promise<void> {
  await writeCoupon(request, response, true);
}
