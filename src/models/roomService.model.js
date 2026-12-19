import { db } from '../config/db.js';

/** Room service (in-room dining): the room service outlet's menu and its orders. Tables are the pos_* ones. */

export const ROOM_SERVICE_OUTLET_CODE = 'OUT-IRD';

export function findOutlet(hotelId = null) {
  const q = db('pos_outlets').where({ code: ROOM_SERVICE_OUTLET_CODE });
  if (hotelId != null) q.where({ hotel_id: hotelId });
  return q.first();
}

/* ---- menu ------------------------------------------------------------------------------ */

export function categories(outletId, { activeOnly = false } = {}) {
  const q = db('pos_categories').where({ outlet_id: outletId }).orderBy([{ column: 'section' }, { column: 'display_order' }, { column: 'name' }]);
  if (activeOnly) q.where({ is_active: true });
  return q;
}

export function findCategory(id) {
  return db('pos_categories').where({ id }).first();
}

export async function createCategory(fields) {
  const [id] = await db('pos_categories').insert(fields);
  return id;
}

export function updateCategory(id, fields) {
  return db('pos_categories').where({ id }).update({ ...fields, updated_at: new Date() });
}

export function deleteCategory(id) {
  return db('pos_categories').where({ id }).del();
}

/** Menu items of the outlet with their category. `guestView` hides unavailable items and hidden categories. */
export function menuItems(outletId, { guestView = false } = {}) {
  const q = db('pos_menu_items as m')
    .leftJoin('pos_categories as c', 'c.id', 'm.category_id')
    .where('m.outlet_id', outletId)
    .select('m.*', 'c.name as category_name', 'c.section as section', 'c.display_order as category_order')
    .orderBy([{ column: 'c.display_order' }, { column: 'm.name' }]);
  if (guestView) q.where('m.is_available', true).where((w) => w.whereNull('c.id').orWhere('c.is_active', true));
  return q;
}

export function findMenuItem(id) {
  return db('pos_menu_items').where({ id }).first();
}

export function findMenuItemsByIds(outletId, ids) {
  return db('pos_menu_items').where({ outlet_id: outletId }).whereIn('id', ids);
}

export function findMenuItemByName(outletId, name) {
  return db('pos_menu_items').where({ outlet_id: outletId, name }).first();
}

export async function createMenuItem(fields) {
  const [id] = await db('pos_menu_items').insert(fields);
  return id;
}

export function updateMenuItem(id, fields) {
  return db('pos_menu_items').where({ id }).update({ ...fields, updated_at: new Date() });
}

export function deleteMenuItem(id) {
  return db('pos_menu_items').where({ id }).del();
}

/* ---- orders ---------------------------------------------------------------------------- */

const ordersWithStay = () =>
  db('pos_orders as o')
    .leftJoin('stays as s', 's.id', 'o.stay_id')
    .leftJoin('guests as g', 'g.id', 's.guest_id')
    .leftJoin('rooms as r', 'r.id', 'o.room_id')
    .select('o.*', 'r.number as room_number', 's.reference as stay_reference', 'g.first_name', 'g.last_name');

/** Room service orders, newest first. `active` = not yet delivered or voided; `since` limits the rest. */
export function listOrders(outletId, { statuses, since, limit = 100 }) {
  const q = ordersWithStay()
    .where((w) => w.where('o.outlet_id', outletId).orWhere('o.order_type', 'room_service'))
    .orderBy('o.created_at', 'desc')
    .limit(limit);
  if (statuses?.length) q.whereIn('o.status', statuses);
  if (since) q.where('o.created_at', '>=', since);
  return q;
}

export function findOrder(id) {
  return ordersWithStay().where('o.id', id).first();
}

export function ordersForStay(stayId, outletId) {
  return db('pos_orders')
    .where({ stay_id: stayId })
    .where((w) => w.where('outlet_id', outletId).orWhere('order_type', 'room_service'))
    .orderBy('created_at', 'desc')
    .limit(30);
}

export function itemsForOrders(orderIds) {
  if (!orderIds.length) return Promise.resolve([]);
  return db('pos_order_items').whereIn('order_id', orderIds).orderBy('id');
}

export function updateOrder(id, fields, trx = db) {
  return trx('pos_orders').where({ id }).update({ ...fields, updated_at: new Date() });
}
