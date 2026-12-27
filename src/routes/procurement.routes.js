import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import * as procurement from '../controllers/procurement.controller.js';

/** Mounted at /admin/procurement */
const router = Router();

router.get('/vendors', authorize('procurement:read'), procurement.listVendors);
router.post('/vendors', authorize('procurement:write'), procurement.createVendor);
router.delete('/vendors/:id', authorize('procurement:write'), procurement.deleteVendor);
router.get('/orders', authorize('procurement:read'), procurement.listOrders);
router.post('/orders', authorize('procurement:write'), procurement.createOrder);
router.get('/orders/:id', authorize('procurement:read'), procurement.getOrder);
router.post('/orders/:id/receive', authorize('procurement:write'), procurement.receive);

export default router;
