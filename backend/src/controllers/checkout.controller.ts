import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import type { CheckoutResponse } from '../interfaces/checkout.interface.js';
import { evaluatePurchase, PurchaseError, toCheckoutQuoteResponse } from '../helpers/purchase.helper.js';
import { UserModel } from '../models/user.model.js';

type QuoteResponse = Response<CheckoutResponse, AuthLocals>;

export async function quoteCheckout(request: Request<Record<string, string>, CheckoutResponse, unknown>, response: QuoteResponse): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  if (Object.keys(request.query).length || new URLSearchParams(request.originalUrl.split('?')[1] ?? '').size) {
    response.status(400).json({ ok: false, msg: 'La operación no admite parámetros de consulta.' });
    return;
  }
  try {
    const evaluation = await evaluatePurchase(request.body);
    // Revisión final de la cuenta.
    const actor = response.locals.authUser;
    const current = actor ? await UserModel.findById(actor.id).select('active role +tokenVersion').lean() : null;
    if (!current || current.active !== true || current.tokenVersion !== response.locals.authTokenVersion) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' });
      return;
    }
    
    if (current.role !== 'CLIENT_ROLE') {
      response.status(403).json({ ok: false, msg: 'Se requiere una cuenta de cliente.' });
      return;
    }

    response.status(200).json(toCheckoutQuoteResponse(evaluation));

  } catch (error: unknown) {
    
    if (error instanceof PurchaseError && error.kind === 'INVALID_REQUEST') {
      response.status(400).json({ ok: false, msg: 'La selección de productos o el formato del cupón no son válidos.' });
    } else if (error instanceof PurchaseError && error.kind === 'CART_UNAVAILABLE') {
      response.status(409).json({ ok: false, code: 'CART_UNAVAILABLE',
        msg: 'Uno o más productos ya no están disponibles para continuar.', issues: error.issues ?? [] });
    } else if (error instanceof PurchaseError && error.kind === 'AMOUNT_OUT_OF_RANGE') {
      response.status(409).json({ ok: false, code: 'AMOUNT_OUT_OF_RANGE', msg: 'Los importes no pueden representarse. Revisa las cantidades.' });
    } else {
      const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError ||
        error instanceof mongoose.mongo.MongoServerSelectionError;
      response.status(unavailable ? 503 : 500).json({ ok: false,
        msg: unavailable ? 'Servicio temporalmente no disponible.' : 'No se pudo calcular la cotización.' });
    }
  }
}
