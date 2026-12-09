import crypto from 'node:crypto';
import { providerFetch, providerError } from './http.js';

/**
 * Flutterwave v3 (https://developer.flutterwave.com/docs). Amounts are in the major unit (naira, dollars).
 * Every function takes the gateway config: { secretKey, publicKey, webhookSecret }.
 * webhookSecret is the "secret hash" set in the Flutterwave dashboard; it arrives in the verif-hash header.
 */

const BASE = 'https://api.flutterwave.com/v3';
const LABEL = 'Flutterwave';

async function call(cfg, method, path, body) {
  const { ok, httpStatus, payload } = await providerFetch(LABEL, `${BASE}${path}`, { method, secretKey: cfg.secretKey, body });
  if (!ok || payload.status === 'error') throw providerError(LABEL, httpStatus, payload);
  return payload.data;
}

export const id = 'flutterwave';
export const label = 'Flutterwave';
export const description = 'Card, bank transfer, USSD or mobile money';

export const modeOf = (secretKey) => (/^FLWSECK_TEST/i.test(secretKey || '') ? 'test' : /^FLWSECK/i.test(secretKey || '') ? 'live' : 'unknown');

export async function initialize(cfg, { reference, amountMinor, currency, email, name, callbackUrl, metadata, title }) {
  const data = await call(cfg, 'POST', '/payments', {
    tx_ref: reference,
    amount: amountMinor / 100,
    currency,
    redirect_url: callbackUrl,
    customer: { email, name },
    customizations: { title: title || 'Room booking' },
    meta: metadata,
  });
  return { authorizationUrl: data.link, accessCode: null };
}

export async function verify(cfg, reference) {
  let d;
  try {
    d = await call(cfg, 'GET', `/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
  } catch (err) {
    // Flutterwave answers "No transaction was found" until the guest actually pays.
    if (/no transaction/i.test(err.message)) return { status: 'pending' };
    throw err;
  }
  const status = d.status === 'successful' ? 'success' : d.status === 'failed' ? 'failed' : 'pending';
  return {
    status,
    amountMinor: Math.round(Number(d.amount) * 100),
    currency: String(d.currency || '').toUpperCase(),
    channel: d.payment_type === 'card' ? 'card' : d.payment_type || null,
    cardLast4: d.card?.last_4digits || null,
    paidAt: d.created_at || null,
    gatewayResponse: d.processor_response || null,
    providerTransactionId: d.id ? String(d.id) : null,
  };
}

export async function refund(cfg, { providerTransactionId }, note) {
  if (!providerTransactionId) throw new Error('Missing Flutterwave transaction id');
  await call(cfg, 'POST', `/transactions/${encodeURIComponent(providerTransactionId)}/refund`, { comments: note });
}

export async function testConnection(cfg) {
  await call(cfg, 'GET', '/balances');
}

/** verif-hash must equal the secret hash configured in the Flutterwave dashboard. */
export function isValidWebhook(cfg, rawBody, headers) {
  const got = headers['verif-hash'];
  if (!cfg.webhookSecret || !got) return false;
  const a = Buffer.from(String(cfg.webhookSecret));
  const b = Buffer.from(String(got));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function webhookReference(event) {
  const ok = event?.event === 'charge.completed' || event?.['event.type'] === 'CARD_TRANSACTION';
  return ok ? event?.data?.tx_ref || event?.txRef || null : null;
}

export function parseCallback(query) {
  return { reference: String(query.tx_ref || query.reference || ''), cancelled: query.status === 'cancelled' || query.cancelled === '1' };
}
