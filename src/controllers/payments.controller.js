import * as gateways from '../services/paymentGateways.service.js';
import { baseUrlOf } from './booking.controller.js';

const actor = (req) => ({ staffId: req.staff.id, ip: req.ip });

/** GET /admin/payments/gateways — settings for the Payments page (secrets are never returned). */
export async function list(req, res) {
  res.json({ success: true, data: await gateways.listForAdmin(baseUrlOf(req)) });
}

/** PUT /admin/payments/gateways/:provider */
export async function update(req, res) {
  await gateways.updateGateway(req.valid.params.provider, req.valid.body, actor(req));
  res.json({ success: true, data: await gateways.listForAdmin(baseUrlOf(req)), message: 'Payment gateway saved' });
}

/** POST /admin/payments/gateways/:provider/test */
export async function test(req, res) {
  const data = await gateways.testGateway(req.valid.params.provider, req.valid.body);
  res.json({ success: true, data, message: data.message });
}

/** PUT /admin/payments/settings — booking currency and pay-at-hotel switch. */
export async function updateSettings(req, res) {
  await gateways.updatePaymentSettings(req.valid.body, actor(req));
  res.json({ success: true, data: await gateways.listForAdmin(baseUrlOf(req)), message: 'Payment settings saved' });
}

/** GET /admin/payments/transactions */
export async function transactions(req, res) {
  res.json({ success: true, data: await gateways.listTransactions(req.valid.query) });
}
