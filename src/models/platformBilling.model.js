import { db, json } from '../config/db.js';

/* ---- subscription_plans ---------------------------------------------------- */

export function listPlans() {
  return db('subscription_plans').orderBy('price_monthly', 'asc');
}

export function findPlanById(id, trx = db) {
  return trx('subscription_plans').where({ id }).first();
}

export function findPlanByCode(code, trx = db) {
  return trx('subscription_plans').where({ code }).first();
}

export async function createPlan(fields) {
  const row = { ...fields };
  if (row.features !== undefined) row.features = json(row.features);
  const [id] = await db('subscription_plans').insert(row);
  return id;
}

export function updatePlan(id, fields) {
  const patch = { ...fields };
  if (patch.features !== undefined) patch.features = json(patch.features);
  return db('subscription_plans').where({ id }).update(patch);
}

/* ---- hotel_subscriptions --------------------------------------------------- */

export function listSubscribers({ status, q } = {}) {
  const query = db('hotels as h')
    .leftJoin('hotel_subscriptions as hs', 'hs.hotel_id', 'h.id')
    .leftJoin('subscription_plans as sp', 'sp.id', 'hs.plan_id')
    .select(
      'h.id as hotel_id',
      'h.name as hotel_name',
      'h.code as hotel_code',
      'h.status as hotel_status',
      'h.plan as hotel_plan_code',
      'hs.id as subscription_id',
      'hs.plan_id',
      'sp.code as plan_code',
      'sp.name as plan_name',
      'hs.status as subscription_status',
      'hs.billing_cycle',
      'hs.amount',
      'hs.currency',
      'hs.current_period_start',
      'hs.current_period_end',
    )
    .orderBy('h.name');

  if (status) query.where('hs.status', status);
  if (q) query.where((w) => w.whereILike('h.name', `%${q}%`).orWhereILike('h.code', `%${q}%`));
  return query;
}

export function findSubscriptionByHotel(hotelId, trx = db) {
  return trx('hotel_subscriptions').where({ hotel_id: hotelId }).first();
}

export async function upsertSubscription(hotelId, fields, trx = db) {
  const existing = await findSubscriptionByHotel(hotelId, trx);
  if (existing) {
    await trx('hotel_subscriptions').where({ id: existing.id }).update(fields);
    return existing.id;
  }
  const [id] = await trx('hotel_subscriptions').insert({ hotel_id: hotelId, ...fields });
  return id;
}

/* ---- platform_transactions ------------------------------------------------- */

export function listTransactions({ hotelId, status, limit = 100 } = {}) {
  const q = db('platform_transactions as pt')
    .leftJoin('hotels as h', 'h.id', 'pt.hotel_id')
    .leftJoin('subscription_plans as sp', 'sp.id', 'pt.plan_id')
    .select('pt.*', 'h.name as hotel_name', 'h.code as hotel_code', 'sp.name as plan_name')
    .orderBy('pt.created_at', 'desc')
    .orderBy('pt.id', 'desc')
    .limit(limit);
  if (hotelId) q.where('pt.hotel_id', hotelId);
  if (status) q.where('pt.status', status);
  return q;
}

export async function createTransaction(fields, trx = db) {
  const [id] = await trx('platform_transactions').insert(fields);
  return id;
}

export function findTransactionById(id, trx = db) {
  return trx('platform_transactions as pt')
    .leftJoin('hotels as h', 'h.id', 'pt.hotel_id')
    .leftJoin('subscription_plans as sp', 'sp.id', 'pt.plan_id')
    .where('pt.id', id)
    .first('pt.*', 'h.name as hotel_name', 'h.code as hotel_code', 'sp.name as plan_name');
}

export function findTransactionByReference(reference, trx = db) {
  return trx('platform_transactions').where({ reference }).first();
}

export function updateTransaction(id, fields, trx = db) {
  return trx('platform_transactions').where({ id }).update(fields);
}

/* ---- platform_payment_gateways --------------------------------------------- */

export function listGateways() {
  return db('platform_payment_gateways').select('*');
}

export function findGateway(provider) {
  return db('platform_payment_gateways').where({ provider }).first();
}

export function upsertGateway(provider, fields) {
  return db('platform_payment_gateways')
    .insert({ provider, ...fields })
    .onConflict('provider')
    .merge(['enabled', 'public_key', 'secret_key_enc', 'webhook_secret_enc', 'updated_by']);
}
