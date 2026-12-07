import jwt from 'jsonwebtoken';
import type { VerifiedAuthToken } from '../interfaces/auth.interface.js';

interface JwtSettings {
  secret: Buffer;
  issuer: string;
  audience: string;
  ttl: number;
}
let settings: JwtSettings | undefined;

export function initializeJwt(): void {
  const encoded = process.env.JWT_SECRET;

  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error('JWT_SECRET debe contener una clave Base64.');
  }
  
  const secret = Buffer.from(encoded, 'base64');
  if (secret.length < 32 || secret.toString('base64') !== encoded) {
    throw new Error('JWT_SECRET debe codificar al menos 32 bytes.');
  }

  const issuer = process.env.JWT_ISSUER?.trim();
  const audience = process.env.JWT_AUDIENCE?.trim();
  if (!issuer || !audience) throw new Error('JWT_ISSUER y JWT_AUDIENCE son obligatorios.');
  
  const rawTtl = process.env.JWT_TTL_SECONDS;
  const ttl = Number(rawTtl);
  if (!rawTtl || !/^\d+$/.test(rawTtl) || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 1800) {
    throw new Error('JWT_TTL_SECONDS debe ser un entero entre 1 y 1800 segundos.');
  }

  settings = { secret, issuer, audience, ttl };
}

function configuration(): JwtSettings {
  if (!settings) throw new Error('La configuración JWT no ha sido inicializada.');
  return settings;
}

export function jwtLifetime(): number {
  return configuration().ttl;
}

export function generateJWT(userId: string, tokenVersion: number): string {
  const config = configuration();
  if (typeof tokenVersion !== 'number' || !Number.isSafeInteger(tokenVersion) || tokenVersion < 0) {
    throw new Error('Versión de autenticación no válida.');
  }
  
  return jwt.sign({ tokenVersion }, config.secret, {
    algorithm: 'HS256', subject: userId, issuer: config.issuer,
    audience: config.audience, expiresIn: config.ttl,
  });
}

export function verifyJWT(token: string): VerifiedAuthToken {
  const config = configuration();
  const payload = jwt.verify(token, config.secret, {
    algorithms: ['HS256'], issuer: config.issuer, audience: config.audience,
    maxAge: config.ttl,
  });

  if (typeof payload !== 'object' || payload === null ||
      Object.keys(payload).some(key => !['sub', 'tokenVersion', 'iss', 'aud', 'iat', 'exp'].includes(key)) ||
      typeof payload.tokenVersion !== 'number' || !Number.isSafeInteger(payload.tokenVersion) || payload.tokenVersion < 0 ||
      typeof payload.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(payload.sub) ||
      payload.iss !== config.issuer || payload.aud !== config.audience ||
      !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.exp) ||
      typeof payload.iat !== 'number' || typeof payload.exp !== 'number' ||
      payload.iat > Math.floor(Date.now() / 1000) || payload.exp - payload.iat !== config.ttl) {
    throw new Error('Payload JWT no válido.');
  }
  return { userId: payload.sub, tokenVersion: payload.tokenVersion };
}
