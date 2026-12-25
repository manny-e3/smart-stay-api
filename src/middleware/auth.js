import { unauthorized, forbidden } from '../utils/errors.js';
import { can, ROLES } from '../config/permissions.js';
import { getHotelPlan, planAllowsFeature, assertSubscriptionActive } from '../config/planFeatures.js';
import { AppError } from '../utils/errors.js';
import { resolveAccessToken } from '../services/auth.service.js';
import { resolveGuestToken } from '../services/guestAuth.service.js';
import { getSettings } from '../services/settings.service.js';

const bearerToken = (req) => {
  const [scheme, token] = (req.get('authorization') || '').split(' ');
  return scheme === 'Bearer' && token ? token : null;
};

/** Staff routes: requires "Authorization: Bearer <staff access token>" and sets req.staff & req.hotelId. */
export async function authenticate(req, res, next) {
  const token = bearerToken(req);
  if (!token) throw unauthorized();
  req.staff = await resolveAccessToken(token);
  if (req.staff.role === 'super_admin') {
    const hdr = Number(req.get('x-hotel-id'));
    req.hotelId = Number.isInteger(hdr) && hdr > 0 ? hdr : null;
  } else {
    req.hotelId = req.staff.hotelId ?? null;
  }
  next();
}

/**
 * Staff routes: the signed-in staff member's role must have this permission.
 * A super_admin inspecting a specific hotel (via X-Hotel-Id) can access hotel-scoped routes too.
 */
export const authorize = (permission) => async (req, res, next) => {
  if (!req.staff) throw unauthorized();
  if (req.staff.role === 'super_admin' && permission !== 'platform:manage' && req.hotelId != null) {
    return next();
  }
  if (can(req.staff.role, permission)) return next();
  // Custom department role: inherit API permissions from its configured baseRole
  if (!ROLES.includes(req.staff.role)) {
    const settings = await getSettings(req.hotelId ?? 1);
    const custom = (settings.custom_roles || []).find((r) => r.id === req.staff.role);
    if (custom?.baseRole && can(custom.baseRole, permission)) return next();
  }
  throw forbidden();
};

/** Blocks /admin/* calls if the hotel's trial has expired or subscription is canceled. */
export async function requireActiveSubscription(req, res, next) {
  if (!req.hotelId || req.staff?.role === 'super_admin') return next();
  const plan = await getHotelPlan(req.hotelId);
  assertSubscriptionActive(plan);
  next();
}

/** Enforces that the active hotel's subscription plan includes `feature`. */
export const requirePlanFeature = (feature) => async (req, res, next) => {
  if (!req.hotelId) return next();
  const plan = await getHotelPlan(req.hotelId);
  if (!plan) return next();
  assertSubscriptionActive(plan);
  if (!planAllowsFeature(plan.code, feature)) {
    throw new AppError(
      403,
      `The ${feature.replace('_', ' ')} module requires a higher subscription plan (current: ${plan.name}).`,
      'PLAN_UPGRADE_REQUIRED',
    );
  }
  next();
};

/** Guest app routes: requires "Authorization: Bearer <guest token>" and sets req.guest. */
export async function authenticateGuest(req, res, next) {
  const token = bearerToken(req);
  if (!token) throw unauthorized();
  req.guest = await resolveGuestToken(token);
  next();
}
