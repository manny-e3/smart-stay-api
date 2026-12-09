import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validators/payments.validator.js';
import * as controller from '../controllers/payments.controller.js';

/** Mounted at /admin/payments — online payment gateways (Paystack, Flutterwave) and the payments list. */
const router = Router();

router.get('/gateways', authorize('payments:manage'), controller.list);
router.put('/gateways/:provider', authorize('payments:manage'), validate({ params: v.providerParam, body: v.updateGatewayBody }), controller.update);
router.post('/gateways/:provider/test', authorize('payments:manage'), validate({ params: v.providerParam, body: v.testGatewayBody }), controller.test);
router.put('/settings', authorize('payments:manage'), validate({ body: v.paymentSettingsBody }), controller.updateSettings);
router.get('/transactions', authorize('payments:read'), validate({ query: v.transactionsQuery }), controller.transactions);

export default router;
