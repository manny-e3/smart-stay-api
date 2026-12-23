import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import * as finance from '../controllers/finance.controller.js';

/** Mounted at /admin/finance */
const router = Router();

router.get('/folios', authorize('finance:read'), finance.listFolios);
router.get('/folios/:id', authorize('finance:read'), finance.getFolio);
router.post('/folios/:id/charge', authorize('finance:write'), finance.postCharge);
router.post('/folios/:id/settle', authorize('finance:write'), finance.settle);
router.get('/reports/manager-daily', authorize('finance:read'), finance.managerDaily);

export default router;
