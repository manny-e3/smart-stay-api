import * as billing from '../services/platformBilling.service.js';

export async function listPlans(req, res) {
  res.json({ success: true, data: await billing.listPlans() });
}

export async function createPlan(req, res) {
  const data = await billing.createPlan(req.valid.body, req.staff, req.ip);
  res.status(201).json({ success: true, data });
}

export async function updatePlan(req, res) {
  const data = await billing.updatePlan(req.valid.params.id, req.valid.body, req.staff, req.ip);
  res.json({ success: true, data });
}

export async function listSubscribers(req, res) {
  res.json({ success: true, data: await billing.listSubscribers(req.query) });
}

export async function updateSubscriber(req, res) {
  const data = await billing.updateSubscriber(req.valid.params.hotelId, req.valid.body, req.staff, req.ip);
  res.json({ success: true, data });
}

export async function listTransactions(req, res) {
  res.json({ success: true, data: await billing.listTransactions(req.query) });
}

export async function createTransaction(req, res) {
  const data = await billing.createTransaction(req.valid.body, req.staff, req.ip);
  res.status(201).json({ success: true, data });
}

export async function listGateways(req, res) {
  res.json({ success: true, data: await billing.listGateways() });
}

export async function updateGateway(req, res) {
  const data = await billing.updateGateway(req.valid.params.provider, req.valid.body, req.staff, req.ip);
  res.json({ success: true, data });
}

export async function mySubscription(req, res) {
  const data = await billing.getHotelSubscriptionSummary(req.hotelId);
  res.json({ success: true, data });
}

export async function startCheckout(req, res) {
  const data = await billing.startHotelSubscriptionCheckout(req.hotelId, req.body, req.staff);
  res.json({ success: true, data });
}

export async function verifyCheckout(req, res) {
  const data = await billing.verifyHotelSubscriptionPayment(req.hotelId, req.body.reference);
  res.json({ success: true, data });
}
