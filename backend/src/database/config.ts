import mongoose from 'mongoose';

export async function dbConnection(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  
  if (!uri) throw new Error('Falta la variable obligatoria MONGODB_URI.');

  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  } catch {
    throw new Error('No se pudo conectar con MongoDB.');
  }
}
