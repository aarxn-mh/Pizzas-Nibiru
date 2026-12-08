import { Router } from 'express';
import { getAdminCoupons, getAdminCouponById, createCoupon, updateCoupon, deactivateCoupon } from '../controllers/coupon.controller.js';
import { validateJWT } from '../middlewares/validate-jwt.middleware.js';
import { validateAdminRole } from '../middlewares/validate-admin-role.middleware.js';

export const adminCouponRouter = Router();
adminCouponRouter.use(validateJWT, validateAdminRole);
adminCouponRouter.get('/', getAdminCoupons);
adminCouponRouter.get('/:id', getAdminCouponById);
adminCouponRouter.post('/', createCoupon);
adminCouponRouter.patch('/:id', updateCoupon);
adminCouponRouter.delete('/:id', deactivateCoupon);
