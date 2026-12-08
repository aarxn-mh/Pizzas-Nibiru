import express, { type Application, type ErrorRequestHandler } from 'express';
import cors from 'cors';
import type { Server as HttpServer } from 'node:http';
import { dbConnection } from '../database/config.js';
import healthRoutes from '../routes/health.routes.js';
import authRoutes from '../routes/auth.routes.js';
import { publicCategoryRouter, adminCategoryRouter } from '../routes/category.routes.js';
import { publicProductRouter, adminProductRouter } from '../routes/product.routes.js';
import { adminUserRouter } from '../routes/user.routes.js';
import { adminCouponRouter } from '../routes/coupon.routes.js';
import { checkoutRouter } from '../routes/checkout.routes.js';
import { orderRouter } from '../routes/order.routes.js';
import { OrderModel } from './order.model.js';
import { UserModel } from './user.model.js';
import { CategoryModel } from './category.model.js';
import { ProductModel } from './product.model.js';
import { CouponModel } from './coupon.model.js';
import { initializeJwt } from '../helpers/jwt.helper.js';
import { initializeLogin } from '../controllers/auth.controller.js';
import { credentialsIpLimit, loginIpLimit } from '../middlewares/login-rate-limit.middleware.js';

export class Server {
  private readonly app: Application;
  private readonly port: number;
  private readonly origin: string;

  constructor() {
    initializeJwt();
    const port = process.env.PORT?.trim();
    this.port = Number(port);

    const origin = process.env.CORS_ORIGIN;
    if (!origin) throw new Error('Falta la variable obligatoria CORS_ORIGIN.');
    
    this.origin = origin;
    this.app = express();
    this.middlewares();
    this.routes();
    this.errorHandlers();
  }

  private middlewares(): void {
    this.app.use(cors({ origin: this.origin }));
    this.app.use(['/api/auth/login', '/api/auth/me', '/api/admin/categories', '/api/admin/products', '/api/admin/users', '/api/admin/coupons', '/api/checkout', '/api/orders'], (_request, response, next) => {
      response.setHeader('Cache-Control', 'no-store');
      next();
    });
    
    // También contar solicitudes cuyo JSON sea rechazado por el parser.
    this.app.post('/api/auth/login', loginIpLimit);
    this.app.patch(['/api/auth/me/email', '/api/auth/me/password'], credentialsIpLimit);
    this.app.use(express.json());
  }

  private routes(): void {
    this.app.use('/api/health', healthRoutes);
    this.app.use('/api/auth', authRoutes);
    this.app.use('/api/categories', publicCategoryRouter);
    this.app.use('/api/admin/categories', adminCategoryRouter);
    this.app.use('/api/products', publicProductRouter);
    this.app.use('/api/admin/products', adminProductRouter);
    this.app.use('/api/admin/users', adminUserRouter);
    this.app.use('/api/admin/coupons', adminCouponRouter);
    this.app.use('/api/checkout', checkoutRouter);
    this.app.use('/api/orders', orderRouter);
  }

  private errorHandlers(): void {
    const handler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
      if (response.headersSent) {
        next(error);
        return;
      }

      const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
      if (status === 400) {
        response.status(400).json({ 
          ok: false, 
          msg: 'El cuerpo JSON no es válido.' 
        });

      } else if (status === 413) {
        response.status(413).json({ 
          ok: false, 
          msg: 'El cuerpo de la solicitud es demasiado grande.' 
        });

      } else if (status === 415) {
        response.status(415).json({ 
          ok: false, 
          msg: 'La codificación de la solicitud no está permitida.' 
        });

      } else if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500) {
        response.status(status).json({ 
          ok: false, 
          msg: 'La solicitud no se pudo procesar.' 
        });

      } else {
        response.status(500).json({ 
          ok: false, 
          msg: 'Error interno del servidor.' 
        });
      }
    };

    this.app.use(handler);
  }

  public async start(): Promise<HttpServer> {

    // a diferencia del constructor, este método permite esperar la conexión.
    await dbConnection();

    try {
      // Esperar la creación del índice único, sin eliminar índices existentes.
      await UserModel.init();
      await initializeLogin();
    } catch {
      throw new Error('No se pudo inicializar el modelo de usuarios y su índice de correo.');
    }

    try {
      await CategoryModel.init();
    } catch {
      throw new Error('No se pudo inicializar el modelo de categorías y su índice de nombre.');
    }

    try {
      await ProductModel.init();
    } catch {
      throw new Error('No se pudo inicializar el modelo de productos y sus índices.');
    }

    try {
      await CouponModel.init();
    } catch {
      throw new Error('No se pudo inicializar el modelo de cupones y su índice de código.');
    }
    
    await OrderModel.init();
    return new Promise((resolve, reject) => {
      const httpServer = this.app.listen(this.port);
      httpServer.once('error', () => {
        reject(new Error(`No se pudo escuchar en el puerto ${this.port}. Comprueba que esté disponible.`));
      });

      httpServer.once('listening', () => {
        console.log(`Escuchando en el puerto ${this.port}. MongoDB conectado.`);
        resolve(httpServer);
      });
    });
  }
}
