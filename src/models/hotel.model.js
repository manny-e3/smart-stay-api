import { db, paginate } from '../config/db.js';

/** Table: hotels (multi-tenant properties managed by platform super_admin). */

export function findById(id, trx = db) {
  return trx('hotels').where({ id }).first();
}

export function findBySlug(slug, trx = db) {
  return trx('hotels').where({ slug }).first();
}

export function findByCode(code, trx = db) {
  return trx('hotels').whereRaw('UPPER(code) = ?', [String(code).toUpperCase()]).first();
}

export function findBySlugOrCodeExcept(slug, code, excludeId, trx = db) {
  return trx('hotels')
    .where((w) => w.where({ slug }).orWhereRaw('UPPER(code) = ?', [String(code).toUpperCase()]))
    .whereNot({ id: excludeId })
    .first('id');
}

export function list({ status, q, page, limit }) {
  const query = db('hotels as h')
    .select('h.*')
    .select(
      db.raw('(SELECT COUNT(*) FROM rooms r WHERE r.hotel_id = h.id AND r.is_active = 1) as room_count'),
      db.raw('(SELECT COUNT(*) FROM staff s WHERE s.hotel_id = h.id AND s.is_active = 1) as staff_count'),
      db.raw("(SELECT COUNT(*) FROM stays st WHERE st.hotel_id = h.id AND st.status = 'checked_in') as active_stay_count"),
    )
    .orderBy('h.name');

  if (status) query.where('h.status', status);
  if (q) {
    query.where((w) =>
      w.whereILike('h.name', `%${q}%`).orWhereILike('h.slug', `%${q}%`).orWhereILike('h.code', `%${q}%`),
    );
  }
  return paginate(query, { page, limit });
}

export async function platformOverview() {
  const [hotels, rooms, stays, staff] = await Promise.all([
    db('hotels').count({ total: '*' }).select(db.raw("SUM(status = 'active') as active")).first(),
    db('rooms').where({ is_active: true }).count({ total: '*' }).first(),
    db('stays').where({ status: 'checked_in' }).count({ total: '*' }).first(),
    db('staff').where({ is_active: true }).whereNotNull('hotel_id').count({ total: '*' }).first(),
  ]);
  return {
    totalHotels: Number(hotels?.total || 0),
    activeHotels: Number(hotels?.active || 0),
    totalRooms: Number(rooms?.total || 0),
    activeStays: Number(stays?.total || 0),
    totalHotelStaff: Number(staff?.total || 0),
  };
}

export async function create(fields, trx = db) {
  const [id] = await trx('hotels').insert(fields);
  return id;
}

export function update(id, fields, trx = db) {
  return trx('hotels').where({ id }).update(fields);
}

export function listAdmins() {
  return db('staff as s')
    .leftJoin('hotels as h', 'h.id', 's.hotel_id')
    .whereIn('s.role', ['admin', 'super_admin'])
    .orderBy('s.role', 'desc')
    .orderBy('h.name')
    .orderBy('s.name')
    .select('s.id', 's.name', 's.email', 's.role', 's.is_active', 's.last_login_at', 's.hotel_id', 'h.name as hotel_name', 'h.code as hotel_code');
}

export function listHardware() {
  return db('devices as d')
    .leftJoin('hotels as h', 'h.id', 'd.hotel_id')
    .leftJoin('rooms as r', 'r.id', 'd.room_id')
    .leftJoin('device_states as ds', 'ds.device_id', 'd.id')
    .where('d.is_active', true)
    .orderBy('h.name')
    .orderBy('d.id', 'desc')
    .select('d.id', 'd.external_id', 'd.name', 'd.type', 'd.hotel_id', 'h.name as hotel_name', 'h.code as hotel_code', 'r.number as room_number', 'ds.online', 'ds.last_seen_at')
    .limit(200);
}

export function listAudit(limit = 50) {
  return db('audit_log as a')
    .leftJoin('staff as s', 's.id', 'a.staff_id')
    .leftJoin('hotels as h', 'h.id', 'a.hotel_id')
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(limit)
    .select('a.id', 'a.action', 'a.entity_type', 'a.entity_id', 'a.details', 'a.ip', 'a.created_at', 's.name as staff_name', 's.email as staff_email', 'h.name as hotel_name');
}
