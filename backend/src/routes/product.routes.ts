import { Router } from 'express';
import {
  getProducts, getPublicProductById, getAdminProducts, getAdminProductById,
  createProduct, updateProduct, deactivateProduct,
} from '../controllers/product.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateAdminRole } from '../middlewares/validate-admin-role.middleware.js';

export const publicProductRouter = Router();
publicProductRouter.get('/', getProducts);
publicProductRouter.get('/:id', getPublicProductById);

export const adminProductRouter = Router();
adminProductRouter.use(validateJWT, validateAdminRole);
adminProductRouter.get('/', getAdminProducts);
adminProductRouter.get('/:id', getAdminProductById);
adminProductRouter.post('/', createProduct);
adminProductRouter.patch('/:id', updateProduct);
adminProductRouter.delete('/:id', deactivateProduct);
