import { Router } from 'express';
import { register, login, getMe, updateMe, changeEmail, changePassword } from '../controllers/auth.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { credentialsAccountLimit, credentialsPasswordLimit, loginAccountLimit } from '../middlewares/login-rate-limit.middleware.js';

const router = Router();
router.post('/register', register);
router.post('/login', (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  next();
}, loginAccountLimit, login);
router.get('/me', validateJWT, getMe);
router.patch('/me', validateJWT, updateMe);
router.patch('/me/email', validateJWT, credentialsAccountLimit, credentialsPasswordLimit, changeEmail);
router.patch('/me/password', validateJWT, credentialsAccountLimit, credentialsPasswordLimit, changePassword);

export default router;
