import { Router } from 'express';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateClientRole } from '../middlewares/validate-client-role.middleware.js';
import { quoteCheckout } from '../controllers/checkout.controller.js';

export const checkoutRouter = Router();
checkoutRouter.use(validateJWT, validateClientRole);
checkoutRouter.post('/quote', quoteCheckout);
