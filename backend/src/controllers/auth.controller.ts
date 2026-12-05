import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import * as argon2 from 'argon2';
import { isValidEmail, UserModel } from '../models/user.model.js';

const fields = ['firstName', 'lastName', 'email', 'phone', 'password', 'confirmPassword'] as const;
type RegistrationData = Record<typeof fields[number], string>;
type RegistrationResponse = { ok: boolean; msg: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
