import { transaction } from '../config/db.js';
import * as Setting from '../models/setting.model.js';
import { recordAudit } from './audit.service.js';
import { badRequest } from '../utils/errors.js';
import { settingsSchema } from '../validators/settings.validator.js';

/** Hotel settings, with the value used when a setting has never been saved. */
export const DEFAULT_SETTINGS = {
  hotel_name: 'SmartStay Hotel',
  hotel_logo_url: null,
  primary_color: '#0B1F3A',
  accent_color: '#FED255',
  ac_min_temp: 18,
  ac_max_temp: 28,
  eco_enabled: true,
  eco_delay_minutes: 30,
  eco_setpoint: 26,
  escalation_minutes: 15,
  phones_per_room: 2,
  low_rating_threshold: 2,
  alert_email_recipients: [],
  // Guests and bookings
  timezone: 'Africa/Lagos',
  booking_mode: 'manual',
  no_show_after_hours: 6,
  checkout_grace_minutes: 60,
  close_requests_on_checkout: true,
  email_access_code_to_guest: true,
  guest_data_retention_days: 365,
  // Guest app
  reception_phone: '',
  guest_faqs: [],
  privacy_notice: '',
  guest_quick_links: [],
  guest_app_login_url: 'smartstay://login',
  guest_commands_per_minute: 30,
  apply_guest_preferences_on_check_in: true,
  // Payments (gateway keys live in the payment_gateways table)
  booking_currency: (process.env.BOOKING_CURRENCY || 'NGN').toUpperCase(),
  pay_at_hotel_enabled: true,
  // Per-hotel custom role -> allowed route prefixes overrides & custom role definitions
  role_access: {},
  custom_roles: [],
};

// Short cache so busy code (board, escalation) doesn't read the table every time,
// while other API servers still pick up changes within a few seconds.
const CACHE_MS = 10_000;
const cacheByHotel = new Map();

export async function getSettings(hotelId = 1) {
  const hid = hotelId ?? 1;
  const hit = cacheByHotel.get(hid);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const rows = await Setting.findAll(hid);
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const data = { ...DEFAULT_SETTINGS, ...Object.fromEntries(Object.entries(stored).filter(([k]) => k in DEFAULT_SETTINGS)) };
  cacheByHotel.set(hid, { data, at: Date.now() });
  return data;
}

export const clearSettingsCache = (hotelId = null) => {
  if (hotelId != null) cacheByHotel.delete(hotelId);
  else cacheByHotel.clear();
};

/** Accepts a full or partial settings object, checks the merged result and saves what changed. */
export async function updateSettings(input, { staffId, hotelId = 1, ip } = {}) {
  const hid = hotelId ?? 1;
  const current = await getSettings(hid);
  const parsed = settingsSchema.safeParse({ ...current, ...input });
  if (!parsed.success) {
    throw badRequest('Validation failed', parsed.error.issues.map((i) => ({ field: `body.${i.path.join('.')}`, message: i.message })));
  }
  const changed = Object.keys(parsed.data).filter((k) => JSON.stringify(parsed.data[k]) !== JSON.stringify(current[k]));
  if (changed.length) {
    await transaction(async (trx) => {
      for (const key of changed) await Setting.upsert(key, parsed.data[key], staffId, trx, hid);
      await recordAudit(
        {
          actor: staffId ? { type: 'staff', id: staffId } : { type: 'system' },
          action: 'settings.update',
          entityType: 'settings',
          details: Object.fromEntries(changed.map((k) => [k, { from: current[k], to: parsed.data[k] }])),
          ip,
        },
        trx,
      );
    });
  }
  clearSettingsCache(hid);
  return getSettings(hid);
}
