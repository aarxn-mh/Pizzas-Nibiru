import type { Request, Response } from 'express';
import mongoose, { Types } from 'mongoose';
import type { AuthLocals } from '../interfaces/auth.interface.js';
import type { AcceptedQuote } from '../interfaces/order.interface.js';
import { OrderModel } from '../models/order.model.js';
import { UserModel } from '../models/user.model.js';
import { normalizeOrderRequest, orderRequestHash, quoteFingerprint, toOrderDto } from '../helpers/order.helper.js';
import { calculatePurchase, evaluatePurchase, PurchaseError, toCheckoutQuoteResponse } from '../helpers/purchase.helper.js';

export async function createOrder(request: Request, response: Response<unknown, AuthLocals>): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  const intent = normalizeOrderRequest(request.body);
  if (!intent || Object.keys(request.query).length || new URLSearchParams(request.originalUrl.split('?')[1] ?? '').size) {
    response.status(400).json({ ok: false, msg: 'La solicitud de pedido no es válida.' }); return;
  }
  const actor = response.locals.authUser;
  if (!actor) { response.status(401).json({ ok: false, msg: 'Autenticación requerida.' }); return; }
  const hash = orderRequestHash(intent), filter = { user: actor.id, idempotencyKey: intent.idempotencyKey };
  const authorized = async (): Promise<boolean> => {
    const user = await UserModel.findById(actor.id).select('active role +tokenVersion').lean();
    if (!user || user.active !== true || user.tokenVersion !== response.locals.authTokenVersion) {
      response.setHeader('WWW-Authenticate', 'Bearer'); response.status(401).json({ ok: false, msg: 'Autenticación requerida o token no válido.' }); return false;
    }
    if (user.role !== 'CLIENT_ROLE') { response.status(403).json({ ok: false, msg: 'Se requiere una cuenta de cliente.' }); return false; }
    return true;
  };
  const recover = async (): Promise<boolean> => {
    const existing = await OrderModel.findOne(filter).select('+requestHash +idempotencyKey');
    if (!existing) return false;
    if (!await authorized()) return true;
    await existing.validate();
    if (existing.requestHash !== hash) response.status(409).json({ ok: false, code: 'IDEMPOTENCY_CONFLICT', msg: 'La clave corresponde a otra intención de compra.' });
    else response.status(200).json({ ok: true, msg: 'Pedido registrado.', order: toOrderDto(existing) });
    return true;
  };
  const conflict = async (code: string, evaluation: ReturnType<typeof calculatePurchase>): Promise<void> => {
    if (await recover()) return;
    const current = toCheckoutQuoteResponse(evaluation);
    response.status(409).json({ ok: false, code, msg: code === 'COUPON_REJECTED' ? 'El cupón ya no puede aplicarse.' : 'La cotización cambió. Revisa y confirma nuevamente.', quote: current.quote, evaluatedAt: current.evaluatedAt });
  };
  try {
    if (await recover()) return;
    const selection = { items: intent.items, ...(intent.couponCode === undefined ? {} : { couponCode: intent.couponCode }) };
    let evaluation = await evaluatePurchase(selection);
    if (evaluation.coupon.status === 'REJECTED') { await conflict('COUPON_REJECTED', evaluation); return; }
    if (quoteFingerprint(toCheckoutQuoteResponse(evaluation).quote as AcceptedQuote) !== quoteFingerprint(intent.acceptedQuote)) { await conflict('QUOTE_CHANGED', evaluation); return; }
    if (!await authorized()) return;
    const coupon = evaluation.coupon.status === 'APPLIED' ? { couponId: evaluation.coupon.couponId, data: evaluation.coupon.data } : null;
    // Sin nuevas lecturas: comprueba el reloj final con los datos ya evaluados.
    evaluation = calculatePurchase(selection, evaluation.lines, coupon, new Date());
    if (evaluation.coupon.status === 'REJECTED') { await conflict('COUPON_REJECTED', evaluation); return; }
    if (quoteFingerprint(toCheckoutQuoteResponse(evaluation).quote as AcceptedQuote) !== quoteFingerprint(intent.acceptedQuote)) { await conflict('QUOTE_CHANGED', evaluation); return; }
    const applied = evaluation.coupon.status === 'APPLIED' ? evaluation.coupon : null;
    const document = new OrderModel({ user: new Types.ObjectId(actor.id), items: evaluation.lines.map(i => ({ product: new Types.ObjectId(i.productId),
      name: i.name, image: i.image, quantity: i.quantity, unitPriceCents: i.priceCents, lineSubtotalCents: i.lineSubtotalCents })),
      subtotalCents: evaluation.subtotalCents, discountCents: evaluation.discountCents, totalCents: evaluation.totalCents,
      ...(applied ? { coupon: { reference: new Types.ObjectId(applied.couponId), code: applied.data.code, description: applied.data.description,
        discountType: applied.data.discountType, valueUnits: applied.data.valueUnits, minimumAmountCents: applied.data.minimumAmountCents,
        startDate: applied.data.startDate, endDate: applied.data.endDate } } : {}),
      deliveryType: intent.deliveryType, ...(intent.address === undefined ? {} : { address: intent.address }), paymentMethod: 'CASH', status: 'PENDING',
      createdAt: evaluation.evaluatedAt, idempotencyKey: intent.idempotencyKey, requestHash: hash });
    // Una única inserción es atómica; las lecturas anteriores no reservan catálogo ni permisos.
    await document.save();
    response.status(201).json({ ok: true, msg: 'Pedido registrado.', order: toOrderDto(document) });
  } catch (error: unknown) {
    try {
      const duplicate = error instanceof mongoose.mongo.MongoServerError && error.code === 11000 &&
        error.keyPattern?.user === 1 && error.keyPattern?.idempotencyKey === 1;
      if (duplicate && await recover()) return;
      if (error instanceof PurchaseError && ['CART_UNAVAILABLE', 'AMOUNT_OUT_OF_RANGE'].includes(error.kind)) {
        if (await recover()) return;
        response.status(409).json({ ok: false, code: error.kind, msg: 'No se puede registrar el pedido con la selección actual.',
          ...(error.kind === 'CART_UNAVAILABLE' ? { issues: error.issues ?? [] } : {}) }); return;
      }
    } catch { /* La recuperación también puede fallar; no asumir que la escritura no ocurrió. */ }
    const unavailable = mongoose.connection.readyState !== 1 || error instanceof mongoose.mongo.MongoNetworkError || error instanceof mongoose.mongo.MongoServerSelectionError;
    response.status(unavailable ? 503 : 500).json({ ok: false, msg: 'No se pudo confirmar el resultado. Reintenta con la misma clave e intención.' });
  }
}
