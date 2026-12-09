import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { db } from '../config/db.js';
import * as Payment from '../models/payment.model.js';
import { providerFor } from '../integrations/payments/index.js';
import { AppError, badRequest, notFound } from '../utils/errors.js';
import { quoteBooking, assertBookable, fulfilBooking, sessionForStay } from './booking.service.js';
import { getGatewayConfig } from './paymentGateways.service.js';
import { recordAudit } from './audit.service.js';

/**
 * Online payment for guest-app bookings, for any provider switched on in the admin (Paystack, Flutterwave).
 *
 *   1. startBookingPayment: price the booking on the server, check a room is free, open the provider's
 *      hosted checkout and remember the booking request. No stay exists yet.
 *   2. The guest pays on the provider's page, which redirects to callbackPage().
 *   3. confirmPayment (called by the app, and by the provider's webhook) verifies the transaction with
 *      the provider, checks amount and currency, then creates the booking exactly once.
 *   4. If the booking can't be created after the money was taken (e.g. the last room went), the
 *      payment is refunded automatically.
 */

const FINAL = ['fulfilled', 'failed', 'abandoned', 'refund_pending', 'refunded'];

const newReference = () => `SSB-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`.toUpperCase();

/** Only app deep links and https pages may be used as the post-payment return address. */
function safeReturnUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return ['smartstay:', 'exp:', 'exps:', 'https:'].includes(u.protocol) ? url : null;
  } catch {
    return null;
  }
}

function callbackUrl(provider, baseUrl) {
  if (provider === 'paystack' && env.paystack.callbackUrl) return env.paystack.callbackUrl;
  return `${env.publicApiUrl || baseUrl}/guest/payments/${provider}/callback`;
}

/** The provider module and its live config; throws when it isn't switched on. */
async function gateway(provider) {
  const p = providerFor(provider);
  const cfg = p ? await getGatewayConfig(provider) : null;
  if (!p || !cfg?.enabled || !cfg.secretKey) {
    throw new AppError(503, `${p?.label || 'Online payment'} is not available right now. Please choose another way to pay.`, 'PAYMENTS_UNAVAILABLE');
  }
  return { p, cfg };
}

/** Same as gateway() but for an existing payment: works even if the provider was switched off since. */
async function gatewayForExisting(provider) {
  const p = providerFor(provider);
  const cfg = p ? await getGatewayConfig(provider) : null;
  if (!p || !cfg?.secretKey) throw new AppError(503, 'This payment provider is no longer set up', 'PAYMENTS_UNAVAILABLE');
  return { p, cfg };
}

/** Step 1. Returns { data, message } with the provider's checkout URL. */
export async function startBookingPayment(body, meta) {
  const provider = body.paymentMethod;
  const { p, cfg } = await gateway(provider);
  const quote = await quoteBooking(body);
  await assertBookable(body, quote);

  const reference = newReference();
  const amountMinor = Math.round(quote.totalAmount * 100);
  const callback = callbackUrl(provider, meta.baseUrl);
  const { returnUrl, paymentMethod, ...bookingRequest } = body;

  const init = await p.initialize(cfg, {
    reference,
    amountMinor,
    currency: quote.currency,
    email: body.guest.email,
    name: `${body.guest.firstName} ${body.guest.lastName}`,
    callbackUrl: callback,
    title: 'Room booking',
    metadata: { purpose: 'booking', guest_name: `${body.guest.firstName} ${body.guest.lastName}`, room_type: body.roomType, nights: quote.nights },
  });

  await Payment.create({
    provider,
    reference,
    purpose: 'booking',
    status: 'pending',
    amount_minor: amountMinor,
    currency: quote.currency,
    email: body.guest.email,
    booking: { request: bookingRequest, quote, returnUrl: safeReturnUrl(returnUrl) },
    access_code: init.accessCode,
    authorization_url: init.authorizationUrl?.slice(0, 255) || null,
  });

  return {
    data: {
      paymentRequired: true,
      provider,
      reference,
      authorizationUrl: init.authorizationUrl,
      accessCode: init.accessCode,
      amount: quote.totalAmount,
      currency: quote.currency,
      quote,
    },
    message: 'Continue to payment to confirm your booking.',
  };
}

/** What the app gets back for a transaction, issuing the one-time guest session if asked to. */
async function describe(tx, { issueSession, meta }) {
  if (tx.status === 'fulfilled') {
    const result = tx.result || {};
    let session = null;
    if (issueSession && result.accessGranted && tx.stay_id && (await Payment.claimSession(tx.id))) {
      session = await sessionForStay(tx.stay_id, meta);
    }
    return { status: 'paid', booking: { ...result, token: session?.token || null, expiresAt: session?.expiresAt || null } };
  }
  if (tx.status === 'refunded' || tx.status === 'refund_pending') {
    return { status: 'refunded', message: tx.failure_reason || 'Your payment was refunded because the booking could not be completed.' };
  }
  if (tx.status === 'failed' || tx.status === 'abandoned') {
    return { status: 'failed', message: tx.gateway_response || 'The payment was not completed.' };
  }
  return { status: 'pending', message: 'We are still waiting for the payment to be confirmed.' };
}

/** Moves pending → processing atomically; only one caller (app or webhook) wins. */
async function claimForProcessing(reference) {
  const n = await db('payment_transactions').where({ reference }).whereIn('status', ['pending', 'paid']).update({ status: 'processing' });
  return n > 0;
}

/**
 * Steps 3–4. Verifies the payment with its provider and creates the booking once.
 * `issueSession` is true only for the app's own call, never for a webhook.
 */
export async function confirmPayment(reference, { issueSession = false, meta = {} } = {}) {
  let tx = await Payment.findByReference(reference);
  if (!tx) throw notFound('Payment');
  if (FINAL.includes(tx.status)) return describe(tx, { issueSession, meta });
  if (tx.status === 'processing') return { status: 'pending', message: 'Confirming your booking…' };

  const { p, cfg } = await gatewayForExisting(tx.provider);
  const remote = await p.verify(cfg, reference);

  if (remote.status !== 'success') {
    const expired = Date.now() - new Date(tx.created_at).getTime() > env.paystack.checkoutMinutes * 60_000;
    if (remote.status === 'failed' || (remote.status === 'abandoned' && expired)) {
      await Payment.update(tx.id, { status: remote.status === 'abandoned' ? 'abandoned' : 'failed', gateway_response: remote.gatewayResponse?.slice(0, 255) || null });
      return describe(await Payment.findByReference(reference), { issueSession, meta });
    }
    return { status: 'pending', message: 'Payment not completed yet.' };
  }

  if (remote.providerTransactionId) await Payment.update(tx.id, { provider_transaction_id: remote.providerTransactionId });
  tx = await Payment.findByReference(reference);

  // Never trust the redirect: the amount and currency must match what we asked for.
  if (Number(remote.amountMinor) !== Number(tx.amount_minor) || remote.currency !== tx.currency) {
    await Payment.update(tx.id, {
      status: 'refund_pending',
      failure_reason: `Amount mismatch: expected ${tx.amount_minor} ${tx.currency}, got ${remote.amountMinor} ${remote.currency}`.slice(0, 255),
    });
    await tryRefund(tx, 'Amount mismatch on booking payment');
    return describe(await Payment.findByReference(reference), { issueSession, meta });
  }

  if (!(await claimForProcessing(reference))) {
    return describe(await Payment.findByReference(reference), { issueSession, meta });
  }

  const payment = {
    provider: tx.provider,
    providerLabel: p.label,
    reference,
    channel: remote.channel || null,
    cardLast4: remote.cardLast4 || null,
    paidAt: remote.paidAt || new Date().toISOString(),
  };
  await Payment.update(tx.id, {
    paid_at: new Date(payment.paidAt),
    channel: payment.channel,
    card_last4: payment.cardLast4,
    gateway_response: remote.gatewayResponse?.slice(0, 255) || null,
  });

  try {
    const result = await fulfilBooking(tx.booking.request, tx.booking.quote, payment, meta);
    await Payment.update(tx.id, { status: 'fulfilled', stay_id: result.stayId, result });
    await Promise.resolve(
      recordAudit({
        actor: { type: 'guest', id: result.guest?.id ?? null },
        action: 'payment.booking_paid',
        entityType: 'stay',
        entityId: result.stayId,
        details: { provider: tx.provider, reference, amount: tx.amount_minor / 100, currency: tx.currency, channel: payment.channel },
        ip: meta.ip,
      }),
    ).catch(() => {});
  } catch (err) {
    const reason = err?.message || 'The booking could not be created';
    await Payment.update(tx.id, { status: 'refund_pending', failure_reason: `${reason}. Your payment is being refunded.`.slice(0, 255) });
    await tryRefund(await Payment.findByReference(reference), reason);
  }
  return describe(await Payment.findByReference(reference), { issueSession, meta });
}

async function tryRefund(tx, note) {
  try {
    const { p, cfg } = await gatewayForExisting(tx.provider);
    await p.refund(cfg, { reference: tx.reference, providerTransactionId: tx.provider_transaction_id }, note.slice(0, 200));
    await Payment.update(tx.id, { status: 'refunded' });
  } catch (err) {
    // Stays refund_pending: staff must refund from the provider's dashboard (visible on the admin Payments page).
    console.error(`[payments] Refund failed for ${tx.provider} ${tx.reference}:`, err.message);
  }
}

/** Provider webhook. Always acknowledge valid ones so the provider stops retrying. */
export async function handleWebhook(provider, rawBody, headers, meta) {
  const p = providerFor(provider);
  if (!p) throw notFound('Payment provider');
  const cfg = await getGatewayConfig(provider);
  if (!cfg?.secretKey || !p.isValidWebhook(cfg, rawBody, headers)) {
    throw new AppError(401, 'Invalid signature', 'INVALID_SIGNATURE');
  }
  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return;
  }
  const reference = p.webhookReference(event);
  if (!reference) return;
  const tx = await Payment.findByReference(reference);
  if (!tx || tx.provider !== provider) return; // not one of ours
  try {
    await confirmPayment(reference, { issueSession: false, meta });
  } catch (err) {
    console.error(`[payments] Webhook processing failed for ${provider} ${reference}:`, err.message);
  }
}

/** Where the provider's page sends the browser afterwards: back into the app when we can. */
export async function callbackPage(provider, query) {
  const p = providerFor(provider);
  if (!p) throw badRequest('Unknown payment provider');
  const { reference, cancelled } = p.parseCallback(query);
  const ref = reference.slice(0, 100);
  const tx = ref ? await Payment.findByReference(ref) : null;
  const returnUrl = tx?.provider === provider ? tx?.booking?.returnUrl || null : null;
  const target = returnUrl
    ? `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}reference=${encodeURIComponent(ref)}${cancelled ? '&cancelled=1' : ''}`
    : null;
  const title = cancelled ? 'Payment cancelled' : 'Payment received';
  const body = cancelled ? 'You can close this page and return to the SmartStay app.' : 'Return to the SmartStay app to see your booking.';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>${target ? `<meta http-equiv="refresh" content="0;url=${esc(target)}">` : ''}
<style>body{font-family:system-ui,sans-serif;background:#0B1F3A;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;text-align:center;padding:24px}
a{display:inline-block;margin-top:20px;background:#FED255;color:#0B1F3A;padding:14px 22px;border-radius:12px;font-weight:700;text-decoration:none}</style></head>
<body><div><h1>${title}</h1><p>${body}</p>${target ? `<a href="${esc(target)}">Open SmartStay</a>` : ''}</div></body></html>`;
}
