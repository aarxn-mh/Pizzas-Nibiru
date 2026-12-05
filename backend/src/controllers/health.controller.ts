import type { Request, Response } from 'express';
import mongoose from 'mongoose';

export function getHealth(_request: Request, response: Response): void {

  // 1 es el estado "connected" de la conexión real administrada por Mongoose.
  const connected = mongoose.connection.readyState === 1;
  
  response.status(connected ? 200 : 503).json({
    ok: connected,
    service: 'pizzas-nibiru-api',
    database: connected ? 'conectada' : 'no disponible',
  });
}
