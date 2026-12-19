import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import * as ctrl from '../controllers/hotels.controller.js';
import * as billingCtrl from '../controllers/platformBilling.controller.js';
import { hotelIdParam, listHotelsQuery, createHotelBody, updateHotelBody } from '../validators/hotels.validator.js';
import {
  planIdParam,
  hotelIdParam as subscriberHotelIdParam,
  providerParam,
  createPlanBody,
  updatePlanBody,
  updateSubscriberBody,
  createTransactionBody,
  updatePlatformGatewayBody,
} from '../validators/platformBilling.validator.js';

const router = Router();

router.use(authenticate, authorize('platform:manage'));

router.get('/overview', ctrl.overview);
router.get('/admins', ctrl.admins);
router.get('/hardware', ctrl.hardware);
router.get('/audit', ctrl.audit);
router.get('/hotels', validate({ query: listHotelsQuery }), ctrl.list);
router.get('/hotels/:id', validate({ params: hotelIdParam }), ctrl.getOne);
router.post('/hotels', validate({ body: createHotelBody }), ctrl.create);
router.patch('/hotels/:id', validate({ params: hotelIdParam, body: updateHotelBody }), ctrl.update);

// Subscription Plans, Subscribers, Transactions & Platform Payment Gateways
router.get('/plans', billingCtrl.listPlans);
router.post('/plans', validate({ body: createPlanBody }), billingCtrl.createPlan);
router.patch('/plans/:id', validate({ params: planIdParam, body: updatePlanBody }), billingCtrl.updatePlan);

router.get('/subscribers', billingCtrl.listSubscribers);
router.put('/subscribers/:hotelId', validate({ params: subscriberHotelIdParam, body: updateSubscriberBody }), billingCtrl.updateSubscriber);

router.get('/transactions', billingCtrl.listTransactions);
router.post('/transactions', validate({ body: createTransactionBody }), billingCtrl.createTransaction);

router.get('/payment-gateways', billingCtrl.listGateways);
router.put('/payment-gateways/:provider', validate({ params: providerParam, body: updatePlatformGatewayBody }), billingCtrl.updateGateway);

export default router;
