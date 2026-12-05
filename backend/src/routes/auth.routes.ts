import { Router } from 'express';
import { register, login, getMe } from '../controllers/auth.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { loginAccountLimit } from '../middlewares/login-rate-limit.middleware.js';

const router = Router();
router.post('/register', register);
router.post('/login', (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  next();
}, loginAccountLimit, login);
router.get('/me', validateJWT, getMe);

export default router;
