import crypto from 'node:crypto';
import { providerFetch, providerError } from './http.js';

/**
 * Paystack (https://paystack.com/docs/api/). Amounts are in the minor unit (kobo/cents).
 * Every function takes the gateway config: { secretKey, publicKey }.
 */

const BASE = 'https://api.paystack.co';
const LABEL = 'Paystack';

async function call(cfg, method, path, body) {
  const { ok, httpStatus, payload } = await providerFetch(LABEL, `${BASE}${path}`, { method, secretKey: cfg.secretKey, body });
  if (!ok || payload.status === false) throw providerError(LABEL, httpStatus, payload);
  return payload.data;
}

export const id = 'paystack';
export const label = 'Paystack';
export const description = 'Card, bank transfer or USSD';

export const modeOf = (secretKey) => (secretKey?.startsWith('sk_live_') ? 'live' : secretKey?.startsWith('sk_test_') ? 'test' : 'unknown');

/** Opens a hosted checkout. Returns { authorizationUrl, accessCode }. */
export async function initialize(cfg, { reference, amountMinor, currency, email, callbackUrl, metadata }) {
  const data = await call(cfg, 'POST', '/transaction/initialize', {
    email,
    amount: amountMinor,
    currency,
    reference,
    callback_url: callbackUrl,
    metadata: { ...metadata, cancel_action: `${callbackUrl}?reference=${encodeURIComponent(reference)}&cancelled=1` },
  });
  return { authorizationUrl: data.authorization_url, accessCode: data.access_code };
}

/** The transaction as Paystack sees it, normalised. */
export async function verify(cfg, reference) {
  const d = await call(cfg, 'GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  const status = d.status === 'success' ? 'success' : ['failed', 'reversed'].includes(d.status) ? 'failed' : d.status === 'abandoned' ? 'abandoned' : 'pending';
  return {
    status,
    amountMinor: Number(d.amount),
    currency: String(d.currency || '').toUpperCase(),
    channel: d.channel || null,
    cardLast4: d.authorization?.last4 || null,
    paidAt: d.paid_at || d.paidAt || null,
    gatewayResponse: d.gateway_response || null,
    providerTransactionId: d.id ? String(d.id) : null,
  };
}

export async function refund(cfg, { reference }, note) {
  await call(cfg, 'POST', '/refund', { transaction: reference, merchant_note: note });
}

/** Checks the secret key works (used by the admin "Test connection" button). */
export async function testConnection(cfg) {
  await call(cfg, 'GET', '/transaction?perPage=1');
}

/** x-paystack-signature = HMAC-SHA512(raw body, secret key). */
export function isValidWebhook(cfg, rawBody, headers) {
  const signature = headers['x-paystack-signature'];
  if (!cfg.secretKey || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha512', cfg.secretKey).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The payment reference a webhook event is about, or null when it's not a successful charge. */
export function webhookReference(event) {
  return event?.event === 'charge.success' ? event?.data?.reference || null : null;
}

/** Reference and cancel flag from the browser return URL query. */
export function parseCallback(query) {
  return { reference: String(query.reference || query.trxref || ''), cancelled: query.cancelled === '1' };
}
