import { db, transaction } from '../config/db.js';
import * as Inventory from '../models/inventory.model.js';
import * as Folio from '../models/folio.model.js';
import * as Room from '../models/room.model.js';
import * as Stay from '../models/stay.model.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';

/** Stock: categories, items, stock movements, minibar restocking (charged to the guest's folio) and guest item issues. */

const STOCK_IN = ['purchase_intake'];
const STOCK_OUT = ['room_refill', 'minibar_refill', 'wastage', 'guest_issue'];
const MINIBAR_MARKUP = 2.5;
const MINIBAR_TAX = 0.075;

const round2 = (n) => Number(Number(n).toFixed(2));

/** Runs fn in the caller's transaction when given one, otherwise in a new one. */
const inTransaction = (trx, fn) => (trx ? fn(trx) : transaction(fn));

/**
 * Applies a stock change to a locked item row and records the movement. Stock never goes below zero:
 * a change that would make it negative throws 409. Returns the new stock level.
 */
async function moveStock(trx, item, { type, delta, unitCost, roomId, staffId, notes }) {
  const newStock = Number(item.current_stock) + delta;
  if (newStock < 0) {
    throw conflict(`Not enough stock for ${item.name}: ${item.current_stock} ${item.unit} available, ${Math.abs(delta)} requested`);
  }
  const cost = Number(unitCost ?? item.unit_cost);
  await Inventory.addTransaction(
    {
      item_id: item.id,
      type,
      quantity: delta,
      unit_cost: cost,
      total_value: round2(cost * Math.abs(delta)),
      room_id: roomId || null,
      staff_id: staffId || null,
      notes: notes || null,
      created_at: new Date(),
    },
    trx,
  );
  await Inventory.updateItem(item.id, { current_stock: newStock, updated_at: new Date() }, trx);
  return newStock;
}

// ---- categories ----

export const listCategories = () => Inventory.listCategories();

export async function createCategory({ name, description }) {
  const id = await Inventory.createCategory({ name, description: description || null });
  return Inventory.findCategory(id);
}

// ---- items ----

export function listItems({ categoryId, lowStock, status, search, hotelId = null } = {}) {
  return Inventory.listItems({ categoryId, lowStock: lowStock === true || lowStock === 'true', status, search, hotelId });
}

async function assertCategory(categoryId) {
  if (categoryId && !(await Inventory.findCategory(categoryId))) throw notFound('Inventory Category');
}

export async function createItem({
  categoryId,
  sku,
  name,
  unit = 'pcs',
  parLevel = 20,
  minReorderLevel = 5,
  currentStock = 0,
  unitCost = 0,
  location,
  guestRequestable = false,
  guestMaxQty = 5,
}) {
  if (!sku || !name) throw badRequest('SKU and Name are required');
  await assertCategory(categoryId);
  const id = await Inventory.createItem({
    category_id: categoryId || null,
    sku,
    name,
    unit,
    par_level: parLevel,
    min_reorder_level: minReorderLevel,
    current_stock: currentStock,
    unit_cost: unitCost,
    location: location || 'Central Warehouse',
    guest_requestable: guestRequestable,
    guest_max_qty: guestMaxQty,
  });
  return Inventory.findItemWithCategory(id);
}

const ITEM_COLUMNS = {
  categoryId: 'category_id',
  sku: 'sku',
  name: 'name',
  unit: 'unit',
  parLevel: 'par_level',
  minReorderLevel: 'min_reorder_level',
  unitCost: 'unit_cost',
  location: 'location',
  isActive: 'is_active',
  guestRequestable: 'guest_requestable',
  guestMaxQty: 'guest_max_qty',
};

/** Edits item details (not stock — use recordTransaction). isActive:false is a soft deactivate. */
export async function updateItem(id, changes) {
  const item = await Inventory.findItem(id);
  if (!item) throw notFound('Inventory Item');
  if (changes.categoryId) await assertCategory(changes.categoryId);
  const fields = {};
  for (const [key, column] of Object.entries(ITEM_COLUMNS)) {
    if (changes[key] !== undefined) fields[column] = changes[key];
  }
  if ('location' in fields && !fields.location) fields.location = null;
  await Inventory.updateItem(id, { ...fields, updated_at: new Date() });
  return Inventory.findItemWithCategory(id);
}

// ---- stock movements ----

/**
 * Records a stock movement. quantity is positive for intake / issue / wastage (the direction comes from the
 * type); for 'adjustment' it is the signed change. Throws 409 if stock would go negative.
 * Returns the new stock level.
 */
export async function recordTransaction({ itemId, type, quantity, unitCost, roomId, notes }, staffId) {
  if (!itemId || !type || quantity === undefined) throw badRequest('itemId, type, and quantity required');
  if (!(await Inventory.findItem(itemId))) throw notFound('Inventory Item');

  const qty = Number(quantity);
  let delta = qty;
  if (STOCK_OUT.includes(type)) delta = -Math.abs(qty);
  else if (STOCK_IN.includes(type)) delta = Math.abs(qty);

  return transaction(async (trx) => {
    const item = await Inventory.findItemForUpdate(itemId, trx);
    return moveStock(trx, item, { type, delta, unitCost, roomId, staffId, notes });
  });
}

export const listTransactions = (filters) => Inventory.listTransactions(filters);

/**
 * Takes consumed minibar items out of stock and, when a guest is checked in with an open folio,
 * charges them at retail price. items: [{ itemId, consumedQty, chargeGuest }]
 */
export async function restockMinibar(roomId, { items = [] }, staffId) {
  const room = await Room.findById(roomId);
  if (!room) throw notFound('Room');
  const stay = await Stay.findCheckedInForRoom(room.id);

  await transaction(async (trx) => {
    const folio = stay ? await Folio.findOpenForStay(stay.id, trx) : null;
    for (const line of items) {
      const invItem = await Inventory.findItemForUpdate(line.itemId, trx);
      if (!invItem) continue;
      const consumed = Number(line.consumedQty || 1);
      await moveStock(trx, invItem, {
        type: 'minibar_refill',
        delta: -consumed,
        roomId: room.id,
        staffId,
        notes: `Replenished after consumption in Room ${room.number}`,
      });

      if (folio && line.chargeGuest !== false) {
        const retailPrice = round2(invItem.unit_cost * MINIBAR_MARKUP);
        const lineTotal = retailPrice * consumed;
        const tax = round2(lineTotal * MINIBAR_TAX);
        await Folio.addCharge(
          { folio_id: folio.id, charge_type: 'minibar', description: `Minibar: ${invItem.name} (x${consumed})`, amount: lineTotal, tax_amount: tax, posted_by_staff_id: staffId || null, created_at: new Date() },
          trx,
        );
        await Folio.increaseBalance(folio.id, lineTotal + tax, trx);
      }
    }
  });
  return room;
}

// ---- guest item requests ----

/**
 * Items guests can request in the guest app: active, guest_requestable, in stock.
 * Returns [{ id, name, unit, category_name, max_qty }] (max_qty = min(guest_max_qty, current_stock)).
 */
export const listGuestRequestable = (trx = db, hotelId = null) => Inventory.listGuestRequestable(trx, hotelId);

/**
 * Takes items out of stock when staff deliver a guest's item request and records a 'guest_issue' movement.
 * Runs in `trx` when given (so the request update and the stock change commit together), otherwise in its own.
 * Throws 404 if the item doesn't exist, 409 if there isn't enough stock.
 * Returns { itemId, quantity, currentStock }.
 */
export async function issueToGuest({ itemId, quantity, roomId, requestId, staffId }, trx) {
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1) throw badRequest('Quantity must be a positive whole number');
  return inTransaction(trx, async (t) => {
    const item = await Inventory.findItemForUpdate(itemId, t);
    if (!item) throw notFound('Inventory Item');
    const currentStock = await moveStock(t, item, {
      type: 'guest_issue',
      delta: -qty,
      roomId,
      staffId,
      notes: requestId ? `Guest request #${requestId}` : 'Guest request',
    });
    return { itemId: item.id, quantity: qty, currentStock };
  });
}
