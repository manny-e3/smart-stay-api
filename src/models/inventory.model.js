import { db, paginate } from '../config/db.js';

/** Tables: inventory_categories, inventory_items, inventory_transactions (stock movements). */

// ---- categories ----

/** Categories with how many active items each has. */
export function listCategories(hotelId = null) {
  const q = db('inventory_categories as c')
    .leftJoin('inventory_items as i', function joinActive() {
      this.on('i.category_id', 'c.id').andOn('i.is_active', db.raw('?', [true]));
    })
    .select('c.id', 'c.name', 'c.description', 'c.created_at')
    .count({ item_count: 'i.id' })
    .groupBy('c.id', 'c.name', 'c.description', 'c.created_at')
    .orderBy('c.name');
  if (hotelId != null) q.where('c.hotel_id', hotelId);
  return q;
}

export function findCategory(id, trx = db) {
  return trx('inventory_categories').where({ id }).first();
}

export async function createCategory(fields) {
  const [id] = await db('inventory_categories').insert(fields);
  return id;
}

// ---- items ----

const itemQuery = (trx = db) =>
  trx('inventory_items as i').leftJoin('inventory_categories as c', 'c.id', 'i.category_id').select('i.*', 'c.name as category_name');

/**
 * Items with category name.
 * lowStock: only items at or below their reorder level. status: 'active' (default) | 'inactive' | 'all'.
 * search: matches name or SKU.
 */
export function listItems({ categoryId, lowStock, status = 'active', search, hotelId = null } = {}) {
  const q = itemQuery().orderBy('i.name');
  if (hotelId != null) q.where('i.hotel_id', hotelId);
  if (categoryId) q.where('i.category_id', categoryId);
  if (lowStock) q.whereRaw('i.current_stock <= i.min_reorder_level');
  if (status === 'active') q.where('i.is_active', true);
  else if (status === 'inactive') q.where('i.is_active', false);
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    q.where((w) => w.where('i.name', 'like', like).orWhere('i.sku', 'like', like));
  }
  return q;
}

export function findItem(id, trx = db) {
  return trx('inventory_items').where({ id }).first();
}

/** Item row locked for update (use inside a transaction before changing stock). */
export function findItemForUpdate(id, trx) {
  return trx('inventory_items').where({ id }).forUpdate().first();
}

export function findItemWithCategory(id, trx = db) {
  return itemQuery(trx).where('i.id', id).first();
}

export async function createItem(fields) {
  const [id] = await db('inventory_items').insert(fields);
  return id;
}

export function updateItem(id, fields, trx = db) {
  return trx('inventory_items').where({ id }).update(fields);
}

export function increaseStock(id, quantity, trx = db) {
  return trx('inventory_items').where({ id }).increment('current_stock', quantity);
}

/**
 * Items guests can request in the guest app: active, guest_requestable and in stock.
 * max_qty is the per-request limit, capped at what is currently in stock.
 * Returns [{ id, name, unit, category_name, max_qty }].
 */
export function listGuestRequestable(trx = db, hotelId = null) {
  const q = trx('inventory_items as i')
    .leftJoin('inventory_categories as c', 'c.id', 'i.category_id')
    .where('i.is_active', true)
    .where('i.guest_requestable', true)
    .where('i.current_stock', '>', 0);
  if (hotelId != null) q.where('i.hotel_id', hotelId);
  return q
    .select('i.id', 'i.name', 'i.unit', 'c.name as category_name', db.raw('LEAST(i.guest_max_qty, i.current_stock) as max_qty'))
    .orderBy([{ column: 'c.name' }, { column: 'i.name' }]);
}

// ---- stock movements ----

/** One stock movement (quantity is negative for stock going out). */
export function addTransaction(fields, trx = db) {
  return trx('inventory_transactions').insert(fields);
}

/** Stock movement history, most recent first. Returns { items, page, limit, total }. */
export function listTransactions({ itemId, type, page, limit } = {}) {
  const q = db('inventory_transactions as t')
    .join('inventory_items as i', 'i.id', 't.item_id')
    .leftJoin('rooms as r', 'r.id', 't.room_id')
    .leftJoin('staff as s', 's.id', 't.staff_id')
    .select('t.*', 'i.name as item_name', 'i.sku as item_sku', 'i.unit as item_unit', 'r.number as room_number', 's.name as staff_name')
    .orderBy([{ column: 't.created_at', order: 'desc' }, { column: 't.id', order: 'desc' }]);
  if (itemId) q.where('t.item_id', itemId);
  if (type?.length) q.whereIn('t.type', type);
  return paginate(q, { page, limit });
}
