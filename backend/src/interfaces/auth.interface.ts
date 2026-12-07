import type { InferSchemaType } from 'mongoose';
import type { UserModel } from '../models/user.model.js';

type StoredUser = InferSchemaType<typeof UserModel.schema>;

export interface AuthUser extends Pick<StoredUser, 'firstName' | 'lastName' | 'email' | 'phone' | 'role'> {
  id: string;
}

export interface AuthLocals {
  authUser?: AuthUser;
  authTokenVersion?: number;
}

export interface VerifiedAuthToken {
  userId: string;
  tokenVersion: number;
}
