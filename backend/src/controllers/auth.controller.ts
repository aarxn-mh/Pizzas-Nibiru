import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import * as argon2 from 'argon2';
import { isValidEmail, isValidTokenVersion, UserModel } from '../models/user.model.js';
import { randomBytes } from 'node:crypto';
import { generateJWT, jwtLifetime } from '../helpers/jwt.helper.js';
import type { AuthLocals, AuthUser } from '../interfaces/auth.interface.js';

let dummyHash: Promise<string> | undefined;
export async function initializeLogin(): Promise<void> {
  dummyHash ??= argon2.hash(randomBytes(32), {
    type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
  });
  await dummyHash;
}

const fields = ['firstName', 'lastName', 'email', 'phone', 'password', 'confirmPassword'] as const;
type RegistrationData = Record<typeof fields[number], string>;
type RegistrationResponse = { ok: boolean; msg: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function login(
  request: Request<Record<string, string>, unknown, unknown>, response: Response,
): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  const body = request.body;
  if (!isObject(body) || Object.keys(body).length !== 2 ||
      !Object.hasOwn(body, 'email') || !Object.hasOwn(body, 'password') ||
      typeof body.email !== 'string' || typeof body.password !== 'string' ||
      !isValidEmail(body.email.trim().toLowerCase()) || [...body.password].length < 1 || [...body.password].length > 128) {
    response.status(400).json({ 
      ok: false, 
      msg: 'La solicitud de inicio de sesión no es válida.' 
    });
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
    const user = await UserModel.findOne({ email: body.email.trim().toLowerCase() }).select('+passwordHash +tokenVersion').lean();
    
    if (!dummyHash) throw new Error('Login no inicializado.');
    const validPassword = await argon2.verify(user?.passwordHash ?? await dummyHash, body.password);
    
    if (!user?.active || !validPassword || !isValidTokenVersion(user.tokenVersion)) {
      response.status(401).json({ 
        ok: false, 
        msg: 'Correo o contraseña incorrectos.' });
      return;
    }
    
    // No usar una versión nueva con una contraseña verificada contra un hash anterior.
    const current = await UserModel.findOne({
      _id: user._id, active: true, email: user.email,
      passwordHash: user.passwordHash, tokenVersion: user.tokenVersion,
    }).select('firstName lastName email phone role').lean();
    if (!current) {
      response.status(401).json({ ok: false, msg: 'Correo o contraseña incorrectos.' });
      return;
    }
    const token = generateJWT(user._id.toString(), user.tokenVersion);
    response.status(200).json({
      ok: true, 
      token, 
      expiresIn: jwtLifetime(),
      user: { 
        id: current._id.toString(),
        firstName: current.firstName,
        lastName: current.lastName,
        email: current.email,
        phone: current.phone,
        role: current.role
      },
    });

  } catch (error: unknown) {
    const unavailable = mongoose.connection.readyState !== 1 ||
      error instanceof mongoose.mongo.MongoNetworkError || error instanceof mongoose.mongo.MongoServerSelectionError;
    
    response.status(unavailable ? 503 : 500).json({
      ok: false, 
      msg: unavailable ? 'Servicio temporalmente no disponible.' : 'Error interno del servidor.',
    });
  }
}

export function getMe(_request: Request, response: Response<unknown, AuthLocals>): void {
  response.setHeader('Cache-Control', 'no-store');
  
  if (!response.locals.authUser) {
    response.status(401).json({ 
      ok: false, 
      msg: 'Autenticación requerida o token no válido.' 
    });
    return;
  }

  response.json({ 
    ok: true, 
    user: response.locals.authUser 
  });
}

const profileFields = ['firstName', 'lastName', 'phone'] as const;
type ProfileChanges = Partial<Pick<AuthUser, typeof profileFields[number]>>;

function validateProfileChanges(body: unknown): ProfileChanges | string {
  if (!isObject(body)) return 'El cuerpo debe ser un objeto JSON.';
  
  const keys = Object.keys(body);
  if (keys.length === 0) return 'Debes proporcionar al menos un dato personal.';
  if (keys.some(key => !profileFields.some(field => field === key))) {
    return 'La solicitud contiene campos no permitidos.';
  }

  const changes: ProfileChanges = {};
  for (const field of profileFields) {
    if (!Object.hasOwn(body, field)) continue;
    
    const value = body[field];
    if (typeof value !== 'string') return 'Los datos personales deben ser cadenas de texto.';
    
    const trimmed = value.trim();
    if (!trimmed) return 'Los datos personales no pueden estar vacíos.';
    changes[field] = trimmed;
  }
  return changes;
}

export async function updateMe(
  request: Request<Record<string, string>, unknown, unknown>,
  response: Response<unknown, AuthLocals>,): Promise<void> {

  response.setHeader('Cache-Control', 'no-store');

  const unauthorized = () => {
    response.setHeader('WWW-Authenticate', 'Bearer');
    response.status(401).json({ 
      ok: false, 
      msg: 'Autenticación requerida o token no válido.' });
  };

  const authenticatedId = response.locals.authUser?.id;
  const authenticatedVersion = response.locals.authTokenVersion;
  if (!authenticatedId || !isValidTokenVersion(authenticatedVersion)) { unauthorized(); return; }

  const changes = validateProfileChanges(request.body);
  if (typeof changes === 'string') {
    response.status(400).json({
      ok: false, 
      msg: changes });
    return;
  }
  if (mongoose.connection.readyState !== 1) {
    response.status(503).json({ 
      ok: false, 
      msg: 'Servicio temporalmente no disponible.' });
    return;
  }

  try {
    // Volver a comprobar active en la escritura cubre cambios posteriores al middleware.
    const user = await UserModel.findOneAndUpdate(
      { _id: authenticatedId, active: true, tokenVersion: authenticatedVersion },
      { $set: changes },
      { returnDocument: 'after', runValidators: true, upsert: false },
    ).select('firstName lastName email phone role');

    if (!user) { unauthorized(); return; }
    response.status(200).json({
      ok: true,
      user: {
        id: user.id, firstName: user.firstName, lastName: user.lastName,
        email: user.email, phone: user.phone, role: user.role,
      },
    });

  } catch (error: unknown) {
    if (error instanceof mongoose.Error.ValidationError) {
      response.status(400).json({ ok: false, msg: 'Los datos personales no son válidos.' });
      return;
    }

    const unavailable = mongoose.connection.readyState !== 1 ||
      error instanceof mongoose.mongo.MongoNetworkError || error instanceof mongoose.mongo.MongoServerSelectionError;
    response.status(unavailable ? 503 : 500).json({
      ok: false, 
      msg: unavailable ? 'Servicio temporalmente no disponible.' : 'Error interno del servidor.',
    });
  }
}

type CredentialRequest = Request<Record<string, string>, unknown, unknown>;
type CredentialResponse = Response<unknown, AuthLocals>;
type CredentialKind = 'email' | 'password';

function validateCredentialChanges(body: unknown, kind: CredentialKind):
  { currentPassword: string; newValue: string } | string {
  const allowed = kind === 'email' ? ['newEmail', 'currentPassword'] :
    ['currentPassword', 'newPassword', 'confirmPassword'];
  
    if (!isObject(body) || Object.keys(body).length !== allowed.length ||
      Object.keys(body).some(key => !allowed.includes(key)) ||
      allowed.some(key => !Object.hasOwn(body, key) || typeof body[key] !== 'string')) {
    return 'El cuerpo debe contener únicamente los campos requeridos.';
  }

  // Los tipos se comprueban antes de normalizar. Nunca transformar contraseñas.
  const currentPassword = body.currentPassword as string;
  if ([...currentPassword].length < 1 || [...currentPassword].length > 128) {
    return 'La contraseña actual debe tener entre 1 y 128 caracteres';
  }

  if (kind === 'email') {
    const newEmail = (body.newEmail as string).trim().toLowerCase();
    if (!isValidEmail(newEmail)) return 'El correo electrónico no tiene un formato válido.';
    return { currentPassword, newValue: newEmail };
  }
  const newPassword = body.newPassword as string;
  if ([...newPassword].length < 8 || [...newPassword].length > 20) {
    return 'La nueva contraseña debe tener entre 8 y 20 caracteres';
  }

  if (newPassword !== body.confirmPassword) return 'Las contraseñas no coinciden.';
  return { currentPassword, newValue: newPassword };
}

function credentialsUnauthorized(response: CredentialResponse): void {
  response.setHeader('WWW-Authenticate', 'Bearer');
  response.status(401).json({ 
    ok: false, 
    msg: 'Autenticación requerida o token no válido.' 
  });
}

function credentialError(response: CredentialResponse, error: unknown): void {
  if (isObject(error) && error.code === 11000 && isObject(error.keyPattern) && error.keyPattern.email === 1) {
    response.status(409).json({ 
      ok: false, 
      msg: 'El correo electrónico ya está registrado.' 
    });
    return;
  }
  if (error instanceof mongoose.Error.ValidationError) {
    response.status(400).json({ 
      ok: false, 
      msg: 'Los datos de las credenciales no son válidos.' 
    });
    return;
  }
  const unavailable = mongoose.connection.readyState !== 1 ||
    error instanceof mongoose.mongo.MongoNetworkError || error instanceof mongoose.mongo.MongoServerSelectionError;
  response.status(unavailable ? 503 : 500).json({
    ok: false, 
    msg: unavailable ? 'Servicio temporalmente no disponible.' : 'Error interno del servidor.',
  });
}

async function changeCredentials(
  request: CredentialRequest, response: CredentialResponse, kind: CredentialKind,): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  
  const id = response.locals.authUser?.id;
  const version = response.locals.authTokenVersion;
  if (!id || !isValidTokenVersion(version)) { credentialsUnauthorized(response); return; }
  
  const data = validateCredentialChanges(request.body, kind);
  if (typeof data === 'string') { 
    response.status(400).json({ 
      ok: false, 
      msg: data 
    }); 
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
    const user = await UserModel.findById(id).select('+passwordHash +tokenVersion').lean();
    if (!user?.active || !isValidTokenVersion(user.tokenVersion) || user.tokenVersion !== version ||
        typeof user.passwordHash !== 'string') {
      credentialsUnauthorized(response);
      return;
    }

    const validPassword = await argon2.verify(user.passwordHash, data.currentPassword);
    if (!validPassword) {
      response.status(403).json({ 
        ok: false, 
        msg: 'La contraseña actual no es correcta.' 
      });
      return;
    }

    if ((kind === 'email' && data.newValue === user.email) ||
        (kind === 'password' && data.newValue === data.currentPassword)) {
      response.status(400).json({ 
        ok: false, 
        msg: kind === 'email'
        ? 'El nuevo correo debe ser diferente del actual.' : 'La nueva contraseña debe ser diferente de la actual.' 
      });
      return;
    }

    // $inc no ejecuta validadores de actualización: comprobar el límite explícitamente.
    if (version === Number.MAX_SAFE_INTEGER) {
      response.status(409).json({ 
        ok: false, 
        msg: 'No se pudo aplicar el cambio por un conflicto de la cuenta.' 
      });
      return;
    }
    
    if (kind === 'email' && await UserModel.exists({ email: data.newValue })) {
      response.status(409).json({ 
        ok: false, 
        msg: 'El correo electrónico ya está registrado.' 
      });
      return;
    }
    
    const changes = kind === 'email' ? { email: data.newValue } : {
      passwordHash: await argon2.hash(data.newValue, {
        type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
      }),
    };
    
    const updated = await UserModel.findOneAndUpdate({
      _id: id, active: true, tokenVersion: version, passwordHash: user.passwordHash, email: user.email,
    }, { $set: changes, $inc: { tokenVersion: 1 } }, {
      returnDocument: 'after', runValidators: true, upsert: false,
    }).select('_id');
    
    if (!updated) {
      const current = await UserModel.findById(id).select('active +tokenVersion').lean();
      if (!current?.active || !isValidTokenVersion(current.tokenVersion) || current.tokenVersion !== version) {
        credentialsUnauthorized(response);
      } else {
        response.status(409).json({ ok: false, msg: 'La cuenta cambió durante la operación. Vuelve a consultar tus datos.' });
      }
      return;
    }

    // Alcance local: este cambio no verifica un nuevo email (notificacion).
    response.status(200).json({
      ok: true, 
      msg: 'Credenciales actualizadas correctamente. Inicia sesión nuevamente.',
    });
  } catch (error: unknown) { credentialError(response, error); }
}

export async function changeEmail(request: CredentialRequest, response: CredentialResponse): Promise<void> {
  await changeCredentials(request, response, 'email');
}

export async function changePassword(request: CredentialRequest, response: CredentialResponse): Promise<void> {
  await changeCredentials(request, response, 'password');
}

function validateRegistration(body: unknown): RegistrationData | string {
  if (!isObject(body)) return 'El cuerpo debe ser un objeto JSON.';
  
  if (Object.keys(body).some(key => !fields.some(field => field === key))) {
    return 'La solicitud contiene campos no permitidos.';
  }

  for (const field of fields) {
    if (!Object.hasOwn(body, field) || typeof body[field] !== 'string') {
      return 'Todos los campos del registro son obligatorios';
    }
  }

  // Ya comprobamos los tipos de los seis campos antes de normalizar.
  const data = body as RegistrationData;
  const firstName = data.firstName.trim();
  const lastName = data.lastName.trim();
  const email = data.email.trim().toLowerCase();
  const phone = data.phone.trim();

  if (!firstName || !lastName || !email || !phone) return 'Los datos personales no pueden estar vacíos.';
  if (!isValidEmail(email)) return 'El correo electrónico no tiene un formato válido.';

  const passwordLength = [...data.password].length;
  
  if (passwordLength < 8 || passwordLength > 20) {
    return 'La contraseña debe tener entre 8 y 20 caracteres max.';
  }

  if (data.password !== data.confirmPassword) return 'Las contraseñas no coinciden.';
  return { firstName, lastName, email, phone, password: data.password, confirmPassword: data.confirmPassword };
}

export async function register(
  request: Request<Record<string, string>, RegistrationResponse, unknown>,
  response: Response<RegistrationResponse>,
): Promise<void> {
  const data = validateRegistration(request.body);

  if (typeof data === 'string') {
    response.status(400).json({ 
      ok: false, 
      msg: data 
    });
    return;
  }

  try {
    const existe = await UserModel.findOne({ email: data.email });
    
    if (existe) {
      response.status(409).json({ 
        ok: false, 
        msg: 'El correo electrónico ya está registrado.' 
      });
      return;
    }

    const passwordHash = await argon2.hash(data.password, {
      type: argon2.argon2id, 
      memoryCost: 19456, 
      timeCost: 2, 
      parallelism: 1,
    });

    const user = new UserModel({
      firstName: data.firstName, lastName: data.lastName, email: data.email, phone: data.phone,
      passwordHash, role: 'CLIENT_ROLE', active: true,
    });

    await user.save();
    response.status(201).json({ 
      ok: true, 
      msg: 'Cliente registrado correctamente' 
    });

  } catch (error: unknown) {

    // El índice cubre también solicitudes simultáneas que superaron findOne().
    if (isObject(error) && error.code === 11000 && isObject(error.keyPattern) && error.keyPattern.email === 1) {
      response.status(409).json({ 
        ok: false, 
        msg: 'El correo electrónico ya está registrado.' 
      });

    } else if (error instanceof mongoose.Error.ValidationError) {
      response.status(400).json({ 
        ok: false, 
        msg: 'Los datos del registro no son válidos.' 
      });

    } else {
      response.status(500).json({ 
        ok: false,
        msg: 'No se pudo completar el registro. Inténtalo más tarde.' 
      });
    }
  }
}
