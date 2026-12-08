import { Router } from 'express';
import { getAdminUsers, getAdminUserById, updateUser, deactivateUser } from '../controllers/user.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateAdminRole } from '../middlewares/validate-admin-role.middleware.js';

export const adminUserRouter = Router();
adminUserRouter.use(validateJWT, validateAdminRole);
adminUserRouter.get('/', getAdminUsers);
adminUserRouter.get('/:id', getAdminUserById);
adminUserRouter.patch('/:id', updateUser);
adminUserRouter.delete('/:id', deactivateUser);

// No existe creación administrativa ni un router público de usuarios.
adminUserRouter.use((_request, response) => {
  response.status(404).json({ 
    ok: false, 
    msg: 'Ruta administrativa de usuarios no encontrada.' 
  });
});
