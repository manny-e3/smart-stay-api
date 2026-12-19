import crypto from 'node:crypto';
import { transaction } from '../config/db.js';
import * as Billing from '../models/platformBilling.model.js';
import * as Hotel from '../models/hotel.model.js';
import { PROVIDERS, PROVIDER_IDS, providerFor } from '../integrations/payments/index.js';
import { getHotelPlan } from '../config/planFeatures.js';
import { encrypt, decrypt } from '../utils/crypto.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';
import { recordAudit } from './audit.service.js';

const safeDecrypt = (text) => {
  try {
    return decrypt(text);
  } catch {
    return null;
  }
};

const maskSecret = (s) => (s && s.length > 8 ? `${s.slice(0, 4)}••••${s.slice(-4)}` : s ? '••••' : '');

const toPlan = (p) => ({
  id: p.id,
  code: p.code,
  name: p.name,
  description: p.description ?? '',
  priceMonthly: Number(p.price_monthly),
  currency: p.currency,
  maxRooms: Number(p.max_rooms),
  maxStaff: Number(p.max_staff),
  features: Array.isArray(p.features) ? p.features : [],
  isActive: Boolean(p.is_active),
  createdAt: p.created_at,
  updatedAt: p.updated_at,
});

/* ---- Plans ----------------------------------------------------------------- */

export async function listPlans() {
  return (await Billing.listPlans()).map(toPlan);
}

export async function createPlan(input, actor, ip) {
  if (await Billing.findPlanByCode(input.code)) throw conflict(`Plan code "${input.code}" already exists`);
  const id = await Billing.createPlan({
    code: input.code,
    name: input.name,
    description: input.description ?? null,
    price_monthly: input.priceMonthly,
    currency: input.currency,
    max_rooms: input.maxRooms,
    max_staff: input.maxStaff,
    features: input.features,
    is_active: input.isActive,
  });
  await recordAudit({ actor: { type: 'staff', id: actor.id }, action: 'platform.plan_create', entityType: 'subscription_plan', entityId: id, details: { code: input.code, name: input.name }, ip });
  return toPlan(await Billing.findPlanById(id));
}

export async function updatePlan(id, patch, actor, ip) {
  const existing = await Billing.findPlanById(id);
  if (!existing) throw notFound('Subscription plan');

  const updates = {};
  if (patch.name !== undefined) updates.name = patch.name;
  if (patch.description !== undefined) updates.description = patch.description;
  if (patch.priceMonthly !== undefined) updates.price_monthly = patch.priceMonthly;
  if (patch.currency !== undefined) updates.currency = patch.currency;
  if (patch.maxRooms !== undefined) updates.max_rooms = patch.maxRooms;
  if (patch.maxStaff !== undefined) updates.max_staff = patch.maxStaff;
  if (patch.features !== undefined) updates.features = patch.features;
  if (patch.isActive !== undefined) updates.is_active = patch.isActive;

  await Billing.updatePlan(id, updates);
  await recordAudit({ actor: { type: 'staff', id: actor.id }, action: 'platform.plan_update', entityType: 'subscription_plan', entityId: id, details: patch, ip });
  return toPlan(await Billing.findPlanById(id));
}

/* ---- Subscribers ----------------------------------------------------------- */

export async function listSubscribers(filters) {
  const rows = await Billing.listSubscribers(filters);
  return rows.map((r) => ({
    hotelId: r.hotel_id,
    hotelName: r.hotel_name,
    hotelCode: r.hotel_code,
    hotelStatus: r.hotel_status,
    subscriptionId: r.subscription_id ?? null,
    planId: r.plan_id ?? null,
    planCode: r.plan_code ?? r.hotel_plan_code ?? 'standard',
    planName: r.plan_name ?? r.hotel_plan_code ?? 'Standard',
    status: r.subscription_status ?? 'active',
    billingCycle: r.billing_cycle ?? 'monthly',
    amount: r.amount != null ? Number(r.amount) : 0,
    currency: r.currency ?? 'NGN',
    currentPeriodStart: r.current_period_start ?? null,
    currentPeriodEnd: r.current_period_end ?? null,
  }));
}

export async function updateSubscriber(hotelId, { planId, status, billingCycle }, actor, ip) {
  const hotel = await Hotel.findById(hotelId);
  if (!hotel) throw notFound('Hotel');
  const plan = await Billing.findPlanById(planId);
  if (!plan) throw notFound('Subscription plan');

  const multiplier = billingCycle === 'yearly' ? 12 : 1;
  const amount = Number(plan.price_monthly) * multiplier;
  const now = new Date();
  const periodEnd = new Date(now.getTime() + (billingCycle === 'yearly' ? 365 : 30) * 86_400_000);

  await transaction(async (trx) => {
    await Billing.upsertSubscription(
      hotelId,
      {
        plan_id: plan.id,
        status,
        billing_cycle: billingCycle,
        amount,
        currency: plan.currency,
        current_period_start: now,
        current_period_end: periodEnd,
      },
      trx,
    );
    await Hotel.update(hotelId, { plan: plan.code }, trx);
  });

  await recordAudit({
    actor: { type: 'staff', id: actor.id },
    action: 'platform.subscription_update',
    entityType: 'hotel',
    entityId: hotelId,
    details: { planCode: plan.code, status, billingCycle, amount },
    ip,
  });

  const all = await listSubscribers();
  return all.find((s) => s.hotelId === hotelId);
}

/* ---- Platform Transactions ------------------------------------------------- */

export async function listTransactions(filters) {
  const rows = await Billing.listTransactions(filters);
  return rows.map((t) => ({
    id: t.id,
    hotelId: t.hotel_id,
    hotelName: t.hotel_name,
    hotelCode: t.hotel_code,
    planId: t.plan_id ?? null,
    planName: t.plan_name ?? null,
    provider: t.provider,
    reference: t.reference,
    amount: Number(t.amount),
    currency: t.currency,
    status: t.status,
    notes: t.notes ?? null,
    paidAt: t.paid_at ?? null,
    createdAt: t.created_at,
  }));
}

export async function createTransaction(input, actor, ip) {
  const hotel = await Hotel.findById(input.hotelId);
  if (!hotel) throw notFound('Hotel');
  const sub = await Billing.findSubscriptionByHotel(input.hotelId);
  const reference = input.reference || `PLAT-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const id = await transaction(async (trx) => {
    const txId = await Billing.createTransaction(
      {
        hotel_id: input.hotelId,
        subscription_id: sub?.id ?? null,
        plan_id: input.planId ?? sub?.plan_id ?? null,
        provider: input.provider,
        reference,
        amount: input.amount,
        currency: input.currency,
        status: input.status,
        notes: input.notes ?? null,
        paid_at: input.status === 'paid' ? new Date() : null,
      },
      trx,
    );

    if (input.status === 'paid') {
      const targetPlanId = input.planId ?? sub?.plan_id;
      const plan = targetPlanId ? await Billing.findPlanById(targetPlanId, trx) : null;
      const days = sub?.billing_cycle === 'yearly' ? 365 : 30;
      const now = new Date();
      if (targetPlanId) {
        await Billing.upsertSubscription(
          input.hotelId,
          {
            plan_id: targetPlanId,
            status: 'active',
            billing_cycle: sub?.billing_cycle ?? 'monthly',
            amount: input.amount,
            currency: input.currency,
            current_period_start: now,
            current_period_end: new Date(now.getTime() + days * 86_400_000),
          },
          trx,
        );
      }
      if (plan) await Hotel.update(input.hotelId, { plan: plan.code }, trx);
    }

    return txId;
  });

  await recordAudit({
    actor: { type: 'staff', id: actor.id },
    action: 'platform.transaction_create',
    entityType: 'platform_transaction',
    entityId: id,
    details: { hotelId: input.hotelId, amount: input.amount, provider: input.provider, status: input.status },
    ip,
  });

  const t = await Billing.findTransactionById(id);
  return {
    id: t.id,
    hotelId: t.hotel_id,
    hotelName: t.hotel_name,
    hotelCode: t.hotel_code,
    planId: t.plan_id ?? null,
    planName: t.plan_name ?? null,
    provider: t.provider,
    reference: t.reference,
    amount: Number(t.amount),
    currency: t.currency,
    status: t.status,
    notes: t.notes ?? null,
    paidAt: t.paid_at ?? null,
    createdAt: t.created_at,
  };
}

/* ---- Platform Payment Gateways --------------------------------------------- */

export async function listGateways() {
  const rows = await Billing.listGateways();
  const byId = Object.fromEntries(rows.map((r) => [r.provider, r]));

  return PROVIDER_IDS.map((id) => {
    const row = byId[id];
    const meta = PROVIDERS[id];
    const secret = row?.secret_key_enc ? safeDecrypt(row.secret_key_enc) : '';
    const webhookSecret = row?.webhook_secret_enc ? safeDecrypt(row.webhook_secret_enc) : '';
    return {
      provider: id,
      label: meta.label,
      enabled: Boolean(row?.enabled),
      publicKey: row?.public_key || '',
      secretKeySet: Boolean(secret),
      secretKeyHint: maskSecret(secret),
      webhookSecretSet: Boolean(webhookSecret),
      webhookSecretHint: maskSecret(webhookSecret),
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export async function updateGateway(provider, { enabled, publicKey, secretKey, webhookSecret }, actor, ip) {
  if (!PROVIDER_IDS.includes(provider)) throw notFound('Payment gateway');
  const existing = await Billing.findGateway(provider);

  const existingSecret = existing?.secret_key_enc ? safeDecrypt(existing.secret_key_enc) : '';
  const existingWebhook = existing?.webhook_secret_enc ? safeDecrypt(existing.webhook_secret_enc) : '';

  const finalSecret = secretKey ? secretKey : existingSecret;
  const finalWebhook = webhookSecret ? webhookSecret : existingWebhook;

  if (enabled && (!publicKey || !finalSecret)) {
    throw badRequest(`Both publicKey and secretKey are required to enable ${PROVIDERS[provider].label}`);
  }

  await Billing.upsertGateway(provider, {
    enabled,
    public_key: publicKey || null,
    secret_key_enc: finalSecret ? encrypt(finalSecret) : null,
    webhook_secret_enc: finalWebhook ? encrypt(finalWebhook) : null,
    updated_by: actor.id,
  });

  await recordAudit({
    actor: { type: 'staff', id: actor.id },
    action: 'platform.gateway_update',
    entityType: 'platform_payment_gateway',
    entityId: provider,
    details: { enabled, publicKeySet: Boolean(publicKey) },
    ip,
  });

  const all = await listGateways();
  return all.find((g) => g.provider === provider);
}

/* ---- Hotel Self-Service Subscription & Checkout ---------------------------- */

export async function getHotelSubscriptionSummary(hotelId) {
  const [current, plans, gateways] = await Promise.all([
    getHotelPlan(hotelId),
    listPlans(),
    listGateways(),
  ]);
  const isExpired = Boolean(
    current &&
      (current.status === 'canceled' ||
        ((current.status === 'trialing' || current.status === 'past_due') &&
          current.periodEnd &&
          new Date(current.periodEnd) < new Date())),
  );
  return {
    subscription: current ? { ...current, isExpired } : null,
    plans: plans.filter((p) => p.isActive),
    gateways: gateways.filter((g) => g.enabled).map((g) => ({ provider: g.provider, label: g.label })),
  };
}

export async function startHotelSubscriptionCheckout(hotelId, { planId, billingCycle = 'monthly', provider, returnUrl }, staff) {
  const hotel = await Hotel.findById(hotelId);
  if (!hotel) throw notFound('Hotel');
  const plan = await Billing.findPlanById(planId);
  if (!plan || !plan.is_active) throw notFound('Subscription plan');

  const gwRow = await Billing.findGateway(provider);
  const secretKey = gwRow?.secret_key_enc ? safeDecrypt(gwRow.secret_key_enc) : '';
  if (!gwRow?.enabled || !gwRow.public_key || !secretKey) {
    throw badRequest(`${provider} is not configured by the platform administrator yet.`);
  }

  const impl = providerFor(provider);
  if (!impl) throw badRequest('Unsupported payment provider');

  const multiplier = billingCycle === 'yearly' ? 12 : 1;
  const amount = Number(plan.price_monthly) * multiplier;
  const amountMinor = Math.round(amount * 100);
  const reference = `SUB-${hotelId}-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const sub = await Billing.findSubscriptionByHotel(hotelId);

  await Billing.createTransaction({
    hotel_id: hotelId,
    subscription_id: sub?.id ?? null,
    plan_id: plan.id,
    provider,
    reference,
    amount,
    currency: plan.currency,
    status: 'pending',
    notes: `${plan.name} (${billingCycle}) checkout`,
  });

  const checkout = await impl.initialize(
    { publicKey: gwRow.public_key, secretKey },
    {
      reference,
      amountMinor,
      currency: plan.currency,
      email: hotel.contact_email || staff.email,
      callbackUrl: returnUrl,
      metadata: { hotelId, planId: plan.id, billingCycle },
    },
  );

  return {
    reference,
    provider,
    amount,
    currency: plan.currency,
    authorizationUrl: checkout.authorizationUrl,
  };
}

export async function verifyHotelSubscriptionPayment(hotelId, reference) {
  const tx = await Billing.findTransactionByReference(reference);
  if (!tx || tx.hotel_id !== hotelId) throw notFound('Transaction');
  if (tx.status === 'paid') {
    return { status: 'paid', subscription: await getHotelPlan(hotelId) };
  }

  const gwRow = await Billing.findGateway(tx.provider);
  const secretKey = gwRow?.secret_key_enc ? safeDecrypt(gwRow.secret_key_enc) : '';
  const impl = providerFor(tx.provider);
  if (!impl || !secretKey) throw badRequest('Payment gateway is not configured');

  const result = await impl.verify({ publicKey: gwRow.public_key, secretKey }, reference);
  if (result.status !== 'success') {
    if (result.status === 'failed') await Billing.updateTransaction(tx.id, { status: 'failed' });
    return { status: result.status };
  }

  const sub = await Billing.findSubscriptionByHotel(hotelId);
  const targetPlanId = tx.plan_id ?? sub?.plan_id;
  const plan = targetPlanId ? await Billing.findPlanById(targetPlanId) : null;
  const cycle = tx.notes?.includes('yearly') ? 'yearly' : sub?.billing_cycle || 'monthly';
  const days = cycle === 'yearly' ? 365 : 30;
  const now = new Date();

  await transaction(async (trx) => {
    await Billing.updateTransaction(tx.id, { status: 'paid', paid_at: now }, trx);
    if (targetPlanId) {
      await Billing.upsertSubscription(
        hotelId,
        {
          plan_id: targetPlanId,
          status: 'active',
          billing_cycle: cycle,
          amount: tx.amount,
          currency: tx.currency,
          current_period_start: now,
          current_period_end: new Date(now.getTime() + days * 86_400_000),
        },
        trx,
      );
    }
    if (plan) await Hotel.update(hotelId, { plan: plan.code }, trx);
  });

  return { status: 'paid', subscription: await getHotelPlan(hotelId) };
}
