import type { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { verifyJWT } from '../helpers/jwt.helper.js';
import { UserModel } from '../models/user.model.js';
import type { AuthLocals } from '../interfaces/auth.interface.js';

export async function validateJWT(
  request: Request, response: Response<unknown, AuthLocals>, next: NextFunction,): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');

  const unauthorized = () => {
    response.setHeader('WWW-Authenticate', 'Bearer');
    response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
  };

  const header = request.get('Authorization');
  const bearer = header?.match(/^Bearer ([^\s,]+)$/i);
  const headerCount = request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === 'authorization').length;
  if (headerCount !== 1 || !bearer?.[1]) { 
    unauthorized(); return; 
  }

  let userId: string;

  try {
    userId = verifyJWT(bearer[1]);
  } catch {
    unauthorized();
    return;
  }

  if (mongoose.connection.readyState !== 1) {
    response.status(503).json({ 
      ok: false, 
      msg: 'Servicio temporalmente no disponible.' 
    });
    return;
  }
  try {
    const user = await UserModel.findById(userId).select('firstName lastName email phone role active');
    if (!user?.active) { 
      unauthorized(); return; 
    }

    response.locals.authUser = {
      id: user.id, firstName: user.firstName, lastName: user.lastName,
      email: user.email, phone: user.phone, role: user.role,
    };
    next();

  } catch (error: unknown) {
    const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError || error instanceof mongoose.mongo.MongoServerSelectionError;
    response.status(unavailable ? 503 : 500).json({
      ok: false, 
      msg: unavailable ? 'Servicio temporalmente no disponible.' : 'Error interno del servidor.',
    });
  }
}
