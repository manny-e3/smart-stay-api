import { transaction } from '../config/db.js';
import * as Hotel from '../models/hotel.model.js';
import * as Staff from '../models/staff.model.js';
import * as Billing from '../models/platformBilling.model.js';
import { hashPassword, isStrongPassword, PASSWORD_RULES, publicStaff } from './auth.service.js';
import { recordAudit } from './audit.service.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';

/** Platform-level hotel onboarding & management (super_admin only). */

const toSlug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'hotel';

const toCode = (slug) => slug.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12) || 'HOTEL';

export const publicHotel = (h) => ({
  id: h.id,
  name: h.name,
  slug: h.slug,
  code: h.code,
  status: h.status,
  plan: h.plan,
  contactEmail: h.contact_email ?? null,
  contactPhone: h.contact_phone ?? null,
  address: h.address ?? null,
  roomCount: h.room_count !== undefined ? Number(h.room_count) : undefined,
  staffCount: h.staff_count !== undefined ? Number(h.staff_count) : undefined,
  activeStayCount: h.active_stay_count !== undefined ? Number(h.active_stay_count) : undefined,
  createdAt: h.created_at,
  updatedAt: h.updated_at,
});

export async function getPlatformOverview() {
  return Hotel.platformOverview();
}

export async function listPlatformAdmins() {
  const rows = await Hotel.listAdmins();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    isActive: Boolean(r.is_active),
    lastLoginAt: r.last_login_at ?? null,
    hotel: r.hotel_id ? { id: r.hotel_id, name: r.hotel_name, code: r.hotel_code } : null,
  }));
}

export async function listPlatformHardware() {
  const rows = await Hotel.listHardware();
  return rows.map((r) => ({
    id: r.id,
    externalId: r.external_id,
    name: r.name,
    type: r.type,
    online: Boolean(r.online),
    lastSeenAt: r.last_seen_at ?? null,
    roomNumber: r.room_number ?? null,
    hotel: r.hotel_id ? { id: r.hotel_id, name: r.hotel_name, code: r.hotel_code } : null,
  }));
}

export async function listPlatformAudit({ limit = 50 } = {}) {
  return Hotel.listAudit(Number(limit) || 50);
}

export async function listPublicHotels(q) {
  const res = await Hotel.list({ status: 'active', q, page: 1, limit: 50 });
  return res.items.map((h) => ({ id: h.id, name: h.name, slug: h.slug, code: h.code }));
}

export async function getPublicHotelByCode(codeOrSlug) {
  const trimmed = String(codeOrSlug || '').trim();
  const h = (await Hotel.findByCode(trimmed)) || (await Hotel.findBySlug(trimmed.toLowerCase()));
  if (!h || h.status !== 'active') throw notFound('Hotel');
  return { id: h.id, name: h.name, slug: h.slug, code: h.code };
}

export async function listHotels(query) {
  const res = await Hotel.list(query);
  return { ...res, items: res.items.map(publicHotel) };
}

export async function getHotel(id) {
  const hotel = await Hotel.findById(id);
  if (!hotel) throw notFound('Hotel');
  return publicHotel(hotel);
}

/** Onboards a new hotel together with its initial hotel admin account and default settings. */
export async function onboardHotel({ name, slug, code, plan, contactEmail, contactPhone, address, admin }, actor, ip) {
  if (!admin?.password || admin.password.length < 6) {
    throw badRequest('Admin password must be at least 6 characters');
  }

  const finalSlug = slug || toSlug(name);
  const finalCode = code || toCode(finalSlug);

  const created = await transaction(async (trx) => {
    if (await Hotel.findBySlug(finalSlug, trx)) throw conflict('A hotel with that slug already exists');
    if (await Hotel.findByCode(finalCode, trx)) throw conflict('A hotel with that code already exists');
    if (await Staff.findByEmail(admin.email, trx)) throw conflict('A staff account with that email already exists');

    const hotelId = await Hotel.create(
      {
        name,
        slug: finalSlug,
        code: finalCode,
        status: 'active',
        plan: plan || 'standard',
        contact_email: contactEmail ?? admin.email,
        contact_phone: contactPhone ?? null,
        address: address ?? null,
      },
      trx,
    );

    const passwordHash = await hashPassword(admin.password);
    const adminId = await Staff.create(
      {
        hotel_id: hotelId,
        name: admin.name,
        email: admin.email.toLowerCase(),
        password_hash: passwordHash,
        role: 'admin',
        is_active: true,
      },
      trx,
    );

    // Seed default settings for the new hotel
    await trx('settings')
      .insert([
        { hotel_id: hotelId, key: 'hotel.name', value: JSON.stringify(name) },
        { hotel_id: hotelId, key: 'hotel.currency', value: JSON.stringify('NGN') },
      ])
      .onConflict(['hotel_id', 'key'])
      .ignore();

    // Attach initial 14-day free trial subscription for the hotel's plan
    const matchedPlan = (await Billing.findPlanByCode(plan || 'standard', trx)) || (await Billing.findPlanByCode('standard', trx));
    if (matchedPlan) {
      const now = new Date();
      await Billing.upsertSubscription(
        hotelId,
        {
          plan_id: matchedPlan.id,
          status: 'trialing',
          billing_cycle: 'monthly',
          amount: matchedPlan.price_monthly,
          currency: matchedPlan.currency,
          current_period_start: now,
          current_period_end: new Date(now.getTime() + 14 * 86_400_000),
        },
        trx,
      );
    }

    const hotel = await Hotel.findById(hotelId, trx);
    const adminRow = await Staff.findById(adminId, trx);
    return { hotel, adminRow };
  });

  await recordAudit({
    actor: { type: 'staff', id: actor.id },
    action: 'hotel.onboarded',
    entityType: 'hotel',
    entityId: created.hotel.id,
    details: { name, slug: finalSlug, code: finalCode, adminEmail: admin.email },
    ip,
  });

  return {
    hotel: publicHotel(created.hotel),
    admin: publicStaff(created.adminRow),
  };
}

export async function updateHotel(id, patch, actor, ip) {
  const existing = await Hotel.findById(id);
  if (!existing) throw notFound('Hotel');

  const updates = {};
  if (patch.name !== undefined) updates.name = patch.name;
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.plan !== undefined) updates.plan = patch.plan;
  if (patch.contactEmail !== undefined) updates.contact_email = patch.contactEmail;
  if (patch.contactPhone !== undefined) updates.contact_phone = patch.contactPhone;
  if (patch.address !== undefined) updates.address = patch.address;

  await Hotel.update(id, updates);

  await recordAudit({
    actor: { type: 'staff', id: actor.id },
    action: 'hotel.updated',
    entityType: 'hotel',
    entityId: id,
    details: updates,
    ip,
  });

  return publicHotel(await Hotel.findById(id));
}
