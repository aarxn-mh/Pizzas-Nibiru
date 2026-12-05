import { createHash } from 'node:crypto';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

const windowMs = 15 * 60 * 1000;
const message = { ok: false, msg: 'Demasiados intentos. Inténtalo más tarde.' };

export const loginIpLimit = rateLimit({
  windowMs, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message,
});

export const loginAccountLimit = rateLimit({
  windowMs, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message,
  
  keyGenerator: request => {
    const body: unknown = request.body;
    const email = typeof body === 'object' && body !== null && 'email' in body && typeof body.email === 'string'
      ? body.email.trim().toLowerCase() : '';
    const account = createHash('sha256').update(email).digest('hex');
    return `${ipKeyGenerator(request.ip ?? request.socket.remoteAddress ?? 'unknown')}:${account}`;
  },

  // Solo conservar intentos finalizados con 401. Se descuentan 2xx, 400, 429 y 5xx.
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_request, response) => response.statusCode !== 401,
});
