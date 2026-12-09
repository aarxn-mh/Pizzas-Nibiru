import { Router } from 'express';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateClientRole } from '../middlewares/validate-client-role.middleware.js';
import { createOrder, getOrders, getOrderById, cancelOrder } from '../controllers/order.controller.js';

export const orderRouter = Router();

orderRouter.use(validateJWT, validateClientRole);
orderRouter.post('/', createOrder);
orderRouter.get('/', getOrders);
orderRouter.get('/:id', getOrderById);
orderRouter.patch('/:id/cancel', cancelOrder);
