import mongoose from 'mongoose';
import { Server } from './models/server.js';

async function main(): Promise<void> {
  const server = new Server();
  await server.start();
}

main().catch(async (error: unknown) => {
  // Los errores del arranque se traducen a mensajes sin URI ni credenciales.
  console.error(error instanceof Error ? error.message : 'No se pudo iniciar la API.');
  try {
    await mongoose.disconnect();
  } catch {
    console.error('No se pudo cerrar la conexión con MongoDB.');
  }
  process.exitCode = 1;
});
