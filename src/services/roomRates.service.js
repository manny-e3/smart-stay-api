import { db } from '../config/db.js';
import { recordAudit } from './audit.service.js';
import { getSettings } from './settings.service.js';
import { notFound } from '../utils/errors.js';

/**
 * Room type rates for app bookings: nightly price and the admin's discount %.
 * The guest app prices bookings by room type, so this is where discounts live.
 */

const toRate = (rt, currency) => {
  const basePrice = Number(rt.base_price ?? 0);
  const discountPercent = Number(rt.discount_percent ?? 0);
  return {
    id: rt.id,
    name: rt.name,
    description: rt.description ?? null,
    maxOccupancy: rt.max_occupancy ?? null,
    basePrice,
    discountPercent,
    discountedPrice: Math.round(basePrice * (1 - discountPercent / 100) * 100) / 100,
    currency,
    roomCount: Number(rt.room_count ?? 0),
  };
};

export async function listRates() {
  const { booking_currency: currency } = await getSettings();
  const rows = await db('room_types as rt')
    .leftJoin('rooms as r', function joinActive() {
      this.on('r.room_type_id', 'rt.id').andOn('r.is_active', db.raw('1'));
    })
    .groupBy('rt.id')
    .select('rt.*')
    .count({ room_count: 'r.id' })
    .orderBy('rt.base_price', 'asc');
  return rows.map((rt) => toRate(rt, currency));
}

/** Updates price / discount of one room type. */
export async function updateRate(id, { basePrice, discountPercent, description }, { staffId, ip } = {}) {
  const current = await db('room_types').where({ id }).first();
  if (!current) throw notFound('Room type');
  const patch = {};
  if (basePrice !== undefined) patch.base_price = basePrice;
  if (discountPercent !== undefined) patch.discount_percent = discountPercent;
  if (description !== undefined) patch.description = description || null;
  if (Object.keys(patch).length) {
    await db('room_types').where({ id }).update(patch);
    await recordAudit({
      actor: staffId ? { type: 'staff', id: staffId } : { type: 'system' },
      action: 'rates.update',
      entityType: 'room_type',
      entityId: id,
      details: {
        name: current.name,
        ...(basePrice !== undefined ? { basePrice: { from: Number(current.base_price), to: basePrice } } : {}),
        ...(discountPercent !== undefined ? { discountPercent: { from: Number(current.discount_percent ?? 0), to: discountPercent } } : {}),
      },
      ip,
    });
  }
  return (await listRates()).find((r) => r.id === id);
}
