import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import * as pos from '../controllers/pos.controller.js';

/** Mounted at /admin/pos */
const router = Router();

router.get('/outlets', authorize('pos:read'), pos.outlets);
router.get('/categories', authorize('pos:read'), pos.categories);
router.get('/menu', authorize('pos:read'), pos.menu);
router.get('/reports/daily-z', authorize('finance:read'), pos.dailyZ);

router.get('/orders', authorize('pos:read'), pos.listOrders);
router.post('/orders', authorize('pos:write'), pos.createOrder);
router.get('/orders/:id', authorize('pos:read'), pos.getOrder);
router.patch('/orders/:id/status', authorize('pos:write'), pos.setStatus);
router.post('/orders/:id/pay', authorize('pos:write'), pos.pay);
router.post('/orders/:id/charge-to-room', authorize('pos:write'), pos.chargeToRoom);

export default router;
