import { Router } from 'express';
import {
  getCategories, getPublicCategoryById, getAdminCategories, getAdminCategoryById,
  createCategory, updateCategory, deactivateCategory,
} from '../controllers/category.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateAdminRole } from '../middlewares/validate-admin-role.middleware.js';

export const publicCategoryRouter = Router();
publicCategoryRouter.get('/', getCategories);
publicCategoryRouter.get('/:id', getPublicCategoryById);

export const adminCategoryRouter = Router();
adminCategoryRouter.use(validateJWT, validateAdminRole);
adminCategoryRouter.get('/', getAdminCategories);
adminCategoryRouter.get('/:id', getAdminCategoryById);
adminCategoryRouter.post('/', createCategory);
adminCategoryRouter.patch('/:id', updateCategory);
adminCategoryRouter.delete('/:id', deactivateCategory);
