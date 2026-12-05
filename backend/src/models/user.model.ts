import { Schema, model } from 'mongoose';

export function isValidEmail(value: string): boolean {
  // Comprobación de formato; no demuestra que el buzón exista.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
}

const userSchema = new Schema({
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, required: true, trim: true },
  email: {
    type: String, required: true, trim: true, lowercase: true, unique: true,
    validate: { validator: isValidEmail, message: 'El correo electrónico no tiene un formato válido.' },
  },
  phone: { type: String, required: true, trim: true },
  passwordHash: { type: String, required: true, select: false, match: /^\$argon2id\$/ },
  role: { type: String, required: true, enum: ['CLIENT_ROLE', 'ADMIN_ROLE'], default: 'CLIENT_ROLE' },
  active: { type: Boolean, required: true, default: true },
  // createdAt: { type: Date, required: true, default: Date.now, immutable: true },
}, { collection: 'users', strict: 'throw' });

// select:false protege consultas; estas transformaciones protegen documentos
// recién guardados o consultados explícitamente con el hash.
userSchema.set('toJSON', {
  transform: (_document, result) => {
    const { passwordHash: _passwordHash, ...publicUser } = result;
    return publicUser;
  },
});

userSchema.set('toObject', {
  transform: (_document, result) => {
    const { passwordHash: _passwordHash, ...publicUser } = result;
    return publicUser;
  },
});

export const UserModel = model('User', userSchema);