import { env } from '../config/env.js';
import { db } from '../config/db.js';
import * as Gateway from '../models/paymentGateway.model.js';
import { PROVIDERS, PROVIDER_IDS, providerFor } from '../integrations/payments/index.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { badRequest, notFound } from '../utils/errors.js';
import { recordAudit } from './audit.service.js';
import { getSettings, updateSettings } from './settings.service.js';

/**
 * Online payment gateways managed from the admin (Payments page).
 * Secret keys are encrypted at rest and never leave the server; the admin only sees a hint.
 * For backward compatibility, PAYSTACK_* env vars are used when Paystack has never been saved in the admin.
 */

const CACHE_MS = 10_000;
const cacheByHotel = new Map();

const safeDecrypt = (text) => {
  try {
    return decrypt(text);
  } catch {
    return null; // encrypted with another DATA_ENCRYPTION_SECRET
  }
};

async function loadAll(hotelId = 1) {
  const hid = hotelId ?? 1;
  const hit = cacheByHotel.get(hid);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const rows = await Gateway.findAll(hid);
  const byId = Object.fromEntries(rows.map((r) => [r.provider, r]));
  const data = {};
  for (const id of PROVIDER_IDS) {
    const row = byId[id];
    if (row) {
      data[id] = {
        provider: id,
        enabled: Boolean(row.enabled),
        publicKey: row.public_key || '',
        secretKey: safeDecrypt(row.secret_key_enc) || '',
        webhookSecret: safeDecrypt(row.webhook_secret_enc) || '',
        updatedAt: row.updated_at,
        source: 'admin',
      };
    } else if (id === 'paystack' && env.paystack.secretKey) {
      data[id] = { provider: id, enabled: true, publicKey: env.paystack.publicKey, secretKey: env.paystack.secretKey, webhookSecret: '', updatedAt: null, source: 'env' };
    } else {
      data[id] = { provider: id, enabled: false, publicKey: '', secretKey: '', webhookSecret: '', updatedAt: null, source: 'none' };
    }
  }
  cacheByHotel.set(hid, { data, at: Date.now() });
  return data;
}

export const clearGatewayCache = (hotelId = null) => {
  if (hotelId != null) cacheByHotel.delete(hotelId);
  else cacheByHotel.clear();
};

/** Full config (with decrypted secrets) for payment code. Never send this to a client. */
export async function getGatewayConfig(provider, hotelId = 1) {
  if (!providerFor(provider)) return null;
  return (await loadAll(hotelId))[provider];
}

const isUsable = (cfg) => Boolean(cfg?.enabled && cfg.secretKey);

/** Providers guests can pay with right now. */
export async function enabledProviders(hotelId = 1) {
  const all = await loadAll(hotelId);
  return PROVIDER_IDS.filter((id) => isUsable(all[id])).map((id) => ({ id, label: PROVIDERS[id].label, description: PROVIDERS[id].description }));
}

/** What the guest app needs to offer payment options. */
export async function paymentOptions(hotelId = 1) {
  const settings = await getSettings(hotelId);
  return { currency: settings.booking_currency, payAtHotel: settings.pay_at_hotel_enabled, providers: await enabledProviders(hotelId) };
}

const hint = (secret) => (secret ? `••••${secret.slice(-4)}` : null);

const urlsFor = (provider, baseUrl) => {
  const base = env.publicApiUrl || baseUrl;
  return {
    webhookUrl: `${base}/guest/payments/${provider}/webhook`,
    callbackUrl: `${base}/guest/payments/${provider}/callback`,
  };
};

/** Admin view: no secrets, only whether they are set and a short hint. */
export async function listForAdmin(baseUrl) {
  const all = await loadAll();
  const settings = await getSettings();
  return {
    currency: settings.booking_currency,
    payAtHotelEnabled: settings.pay_at_hotel_enabled,
    publicApiUrlSet: Boolean(env.publicApiUrl),
    gateways: PROVIDER_IDS.map((id) => {
      const cfg = all[id];
      const p = PROVIDERS[id];
      return {
        provider: id,
        label: p.label,
        description: p.description,
        enabled: cfg.enabled,
        ready: isUsable(cfg),
        mode: cfg.secretKey ? p.modeOf(cfg.secretKey) : null,
        publicKey: cfg.publicKey,
        secretKeySet: Boolean(cfg.secretKey),
        secretKeyHint: hint(cfg.secretKey),
        webhookSecretSet: Boolean(cfg.webhookSecret),
        needsWebhookSecret: id === 'flutterwave',
        source: cfg.source,
        updatedAt: cfg.updatedAt,
        ...urlsFor(id, baseUrl),
      };
    }),
  };
}

/**
 * Saves a provider. Empty/omitted secret fields keep the stored value.
 * input: { enabled?, publicKey?, secretKey?, webhookSecret? }
 */
export async function updateGateway(provider, input, { staffId, ip } = {}) {
  const p = providerFor(provider);
  if (!p) throw notFound('Payment provider');
  const current = await getGatewayConfig(provider);

  const next = {
    enabled: input.enabled ?? current.enabled,
    publicKey: input.publicKey !== undefined ? input.publicKey.trim() : current.publicKey,
    secretKey: input.secretKey ? input.secretKey.trim() : current.secretKey,
    webhookSecret: input.webhookSecret ? input.webhookSecret.trim() : current.webhookSecret,
  };

  if (next.enabled) {
    if (!next.secretKey) throw badRequest(`Add the ${p.label} secret key before turning it on`);
    if (!next.publicKey) throw badRequest(`Add the ${p.label} public key before turning it on`);
    if (provider === 'flutterwave' && !next.webhookSecret) throw badRequest('Add the Flutterwave webhook secret hash before turning it on');
  }
  if (input.secretKey && p.modeOf(next.secretKey) === 'unknown') {
    throw badRequest(provider === 'paystack' ? 'Paystack secret keys start with sk_test_ or sk_live_' : 'Flutterwave secret keys start with FLWSECK');
  }

  await Gateway.upsert(provider, {
    enabled: next.enabled,
    public_key: next.publicKey || null,
    secret_key_enc: next.secretKey ? encrypt(next.secretKey) : null,
    webhook_secret_enc: next.webhookSecret ? encrypt(next.webhookSecret) : null,
    updated_by: staffId ?? null,
  });
  clearGatewayCache();

  await recordAudit({
    actor: staffId ? { type: 'staff', id: staffId } : { type: 'system' },
    action: 'payments.gateway_update',
    entityType: 'payment_gateway',
    details: {
      provider,
      enabled: { from: current.enabled, to: next.enabled },
      publicKeyChanged: next.publicKey !== current.publicKey,
      secretKeyChanged: Boolean(input.secretKey),
      webhookSecretChanged: Boolean(input.webhookSecret),
    },
    ip,
  });
}

/** Checks credentials with the provider: the ones typed in, else the saved ones. */
export async function testGateway(provider, input = {}) {
  const p = providerFor(provider);
  if (!p) throw notFound('Payment provider');
  const saved = await getGatewayConfig(provider);
  const cfg = { ...saved, secretKey: input.secretKey?.trim() || saved.secretKey };
  if (!cfg.secretKey) throw badRequest(`Enter the ${p.label} secret key first`);
  await p.testConnection(cfg);
  return { ok: true, mode: p.modeOf(cfg.secretKey), message: `${p.label} accepted the ${p.modeOf(cfg.secretKey)} secret key` };
}

/** Currency and pay-at-hotel switch (stored with the hotel settings). */
export async function updatePaymentSettings({ currency, payAtHotelEnabled }, meta) {
  const patch = {};
  if (currency !== undefined) patch.booking_currency = currency;
  if (payAtHotelEnabled !== undefined) patch.pay_at_hotel_enabled = payAtHotelEnabled;
  await updateSettings(patch, meta);
}

/** Recent online payments for the admin list. */
export async function listTransactions({ status, provider, limit = 50 } = {}) {
  const q = db('payment_transactions as p')
    .leftJoin('stays as s', 's.id', 'p.stay_id')
    .select(
      'p.id',
      'p.provider',
      'p.reference',
      'p.status',
      'p.amount_minor',
      'p.currency',
      'p.email',
      'p.channel',
      'p.card_last4',
      'p.failure_reason',
      'p.paid_at',
      'p.created_at',
      's.reference as stay_reference',
    )
    .orderBy('p.created_at', 'desc')
    .limit(Math.min(Number(limit) || 50, 200));
  if (status && status !== 'all') q.where('p.status', status);
  if (provider && provider !== 'all') q.where('p.provider', provider);
  const rows = await q;
  return rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    reference: r.reference,
    status: r.status,
    amount: r.amount_minor / 100,
    currency: r.currency,
    email: r.email,
    channel: r.channel,
    cardLast4: r.card_last4,
    failureReason: r.failure_reason,
    paidAt: r.paid_at,
    createdAt: r.created_at,
    stayReference: r.stay_reference,
  }));
}
