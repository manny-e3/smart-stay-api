import { db } from '../config/db.js';
import { AppError } from '../utils/errors.js';

/**
 * Plan tiers and module gating:
 *   - standard (1): core rooms, front desk, guests, requests, alerts, staff, settings, payments
 *   - pro      (2): + pos, room_service, inventory, procurement, finance, energy, rules
 *   - enterprise (3): + pms, dustbins
 */
export const PLAN_TIER = {
  standard: 1,
  pro: 2,
  enterprise: 3,
};

export const FEATURE_MIN_TIER = {
  pos: 2,
  room_service: 2,
  inventory: 2,
  procurement: 2,
  finance: 2,
  energy: 2,
  rules: 2,
  pms: 3,
  dustbins: 3,
};

export function tierForPlanCode(code) {
  return PLAN_TIER[String(code || 'standard').toLowerCase()] ?? 1;
}

export function planAllowsFeature(planCode, feature) {
  const required = FEATURE_MIN_TIER[feature] ?? 1;
  return tierForPlanCode(planCode) >= required;
}

/**
 * Loads the hotel's active subscription + plan.
 * Returns null if the hotel has no subscription row yet (e.g. minimal test fixtures).
 */
export async function getHotelPlan(hotelId) {
  if (!hotelId) return null;
  const row = await db('hotel_subscriptions as hs')
    .join('subscription_plans as sp', 'sp.id', 'hs.plan_id')
    .where('hs.hotel_id', hotelId)
    .first(
      'hs.status as subscription_status',
      'hs.current_period_end',
      'sp.id as plan_id',
      'sp.code',
      'sp.name',
      'sp.max_rooms',
      'sp.max_staff',
    );
  if (row) {
    return {
      planId: row.plan_id,
      code: row.code,
      name: row.name,
      tier: tierForPlanCode(row.code),
      status: row.subscription_status,
      periodEnd: row.current_period_end ?? null,
      maxRooms: Number(row.max_rooms),
      maxStaff: Number(row.max_staff),
    };
  }
  const hotel = await db('hotels').where({ id: hotelId }).first('plan');
  if (!hotel) return null;
  const plan = await db('subscription_plans').where({ code: hotel.plan }).first();
  if (!plan) return null;
  return {
    planId: plan.id,
    code: plan.code,
    name: plan.name,
    tier: tierForPlanCode(plan.code),
    status: 'active',
    maxRooms: Number(plan.max_rooms),
    maxStaff: Number(plan.max_staff),
  };
}

export function assertSubscriptionActive(plan) {
  if (!plan) return;
  if (plan.status === 'canceled') {
    throw new AppError(403, 'Hotel subscription is canceled. Renew to continue.', 'SUBSCRIPTION_INACTIVE');
  }
  if ((plan.status === 'trialing' || plan.status === 'past_due') && plan.periodEnd && new Date(plan.periodEnd) < new Date()) {
    throw new AppError(
      403,
      'Your free trial or billing period has ended. Please record a subscription payment to continue.',
      'SUBSCRIPTION_INACTIVE',
    );
  }
}

export async function assertRoomLimit(hotelId, trx = db) {
  const plan = await getHotelPlan(hotelId);
  if (!plan) return;
  assertSubscriptionActive(plan);
  const row = await trx('rooms').where({ hotel_id: hotelId, is_active: true }).count({ n: '*' }).first();
  if (Number(row?.n || 0) >= plan.maxRooms) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows up to ${plan.maxRooms} active rooms. Upgrade your plan to add more.`,
      'PLAN_LIMIT_REACHED',
    );
  }
}

export async function assertStaffLimit(hotelId, trx = db) {
  const plan = await getHotelPlan(hotelId);
  if (!plan) return;
  assertSubscriptionActive(plan);
  const row = await trx('staff').where({ hotel_id: hotelId, is_active: true }).count({ n: '*' }).first();
  if (Number(row?.n || 0) >= plan.maxStaff) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows up to ${plan.maxStaff} active staff accounts. Upgrade your plan to add more.`,
      'PLAN_LIMIT_REACHED',
    );
  }
}
