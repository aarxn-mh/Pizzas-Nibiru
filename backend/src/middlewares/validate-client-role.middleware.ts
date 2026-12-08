import type { Request, Response, NextFunction } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import { isValidTokenVersion } from '../models/user.model.js';

export function validateClientRole(
  _request: Request, response: Response<unknown, AuthLocals>, next: NextFunction,
): void {
  response.setHeader('Cache-Control', 'no-store');
  const user = response.locals.authUser;
  if (!user || typeof user !== 'object' || Array.isArray(user) || !['id', 'firstName', 'lastName', 'email', 'phone'].every(field => {
    const value: unknown = user[field as keyof typeof user];
    return typeof value === 'string' && value.trim() !== '';
  }) || !isObjectIdOrHexString(user.id) || !isValidTokenVersion(response.locals.authTokenVersion) ||
      !['CLIENT_ROLE', 'ADMIN_ROLE'].includes(user.role)) {
    response.setHeader('WWW-Authenticate', 'Bearer');
    response.status(401).json({ ok: false, msg: 'Autenticación requerida o contexto no válido.' });
    return;
  }
  if (user.role !== 'CLIENT_ROLE') {
    response.status(403).json({ ok: false, msg: 'Se requiere una cuenta de cliente.' });
    return;
  }
  next();
}
