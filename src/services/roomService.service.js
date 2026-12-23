import { randomBytes } from 'node:crypto';
import { transaction } from '../config/db.js';
import * as RS from '../models/roomService.model.js';
import * as Pos from '../models/pos.model.js';
import * as Folio from '../models/folio.model.js';
import * as Stay from '../models/stay.model.js';
import { postOrderToFolio } from './pos.service.js';
import { getSettings } from './settings.service.js';
import { uploadRoomPhoto } from './rooms.service.js';
import { bus, EVENTS } from '../realtime/eventBus.js';
import { badRequest, conflict, notFound } from '../utils/errors.js';

/**
 * Room service (in-room dining). Guests order from the hotel's menu in the app; the order is
 * priced here (never by the app), added to the stay's bill (folio) straight away and sent to the
 * kitchen's Room Service screen, which prints the ticket. Staff manage the menu from the admin.
 */

const DEFAULT_TAX_RATE = 7.5;
const money = (n) => Number(Number(n || 0).toFixed(2));

/** Kitchen flow, in order. Voided orders leave the flow. */
export const ORDER_FLOW = ['sent_to_kitchen', 'preparing', 'on_the_way', 'served'];
const ACTIVE = ['sent_to_kitchen', 'preparing', 'on_the_way'];
const STATUS_LABELS = { sent_to_kitchen: 'Received', preparing: 'Preparing', on_the_way: 'On the way', served: 'Delivered', completed: 'Delivered', voided: 'Cancelled', draft: 'Draft' };

async function outlet(hotelId = null) {
  const row = await RS.findOutlet(hotelId);
  if (!row) throw notFound('Room service kitchen');
  return row;
}

const parseJson = (v) => {
  if (Array.isArray(v)) return v;
  try {
    return v ? JSON.parse(v) : [];
  } catch {
    return [];
  }
};

/* ---- shapes ------------------------------------------------------------------------------ */

const toMenuItem = (m) => ({
  id: m.id,
  name: m.name,
  description: m.description || '',
  price: money(m.price),
  taxRate: Number(m.tax_rate ?? DEFAULT_TAX_RATE),
  categoryId: m.category_id,
  categoryName: m.category_name || 'Other',
  section: m.section || 'food',
  imageUrl: m.image_url || null,
  dietaryTags: parseJson(m.dietary_tags),
  isAvailable: Boolean(m.is_available),
  sku: m.sku,
});

const toCategory = (c) => ({ id: c.id, name: c.name, section: c.section || 'food', displayOrder: c.display_order, isActive: Boolean(c.is_active) });

const toItemLine = (i) => ({ id: i.id, menuItemId: i.menu_item_id, name: i.item_name, quantity: i.quantity, unitPrice: money(i.unit_price), total: money(i.total_price), note: i.special_instructions || '' });

function toGuestOrder(o, items, currency) {
  return {
    id: o.id,
    orderNumber: o.order_number,
    status: o.status,
    statusLabel: STATUS_LABELS[o.status] || o.status,
    deliveryTime: o.delivery_time || null,
    notes: o.notes || '',
    subtotal: money(o.subtotal),
    tax: money(o.tax_amount),
    total: money(o.total_amount),
    currency,
    chargedToRoom: o.payment_status === 'posted_to_room',
    canCancel: o.status === 'sent_to_kitchen',
    createdAt: o.created_at,
    items: items.map(toItemLine),
  };
}

function toStaffOrder(o, items, currency) {
  return {
    ...toGuestOrder(o, items, currency),
    roomNumber: o.room_number || o.table_or_room || null,
    guestName: [o.first_name, o.last_name].filter(Boolean).join(' ') || null,
    stayId: o.stay_id,
    stayReference: o.stay_reference || null,
    source: o.source || 'staff',
    paymentStatus: o.payment_status,
    printedAt: o.printed_at || null,
    updatedAt: o.updated_at,
  };
}

async function withItems(orders, shape) {
  const { booking_currency: currency } = await getSettings();
  const items = await RS.itemsForOrders(orders.map((o) => o.id));
  const byOrder = new Map();
  for (const it of items) {
    if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
    byOrder.get(it.order_id).push(it);
  }
  return orders.map((o) => shape(o, byOrder.get(o.id) || [], currency));
}

async function staffOrder(id) {
  const row = await RS.findOrder(id);
  if (!row) throw notFound('Order');
  return (await withItems([row], toStaffOrder))[0];
}

function announce(action, order) {
  bus.publish(EVENTS.ROOM_SERVICE_ORDER, { action, order });
}

/* ---- guest app ------------------------------------------------------------------------- */

/** The menu guests can order from: available items in visible categories, grouped by Food / Drinks. */
export async function guestMenu(hotelId = null) {
  const out = await outlet(hotelId);
  const [{ booking_currency: currency }, categories, items] = await Promise.all([getSettings(), RS.categories(out.id, { activeOnly: true }), RS.menuItems(out.id, { guestView: true })]);
  const menu = items.map(toMenuItem);
  const used = new Set(menu.map((m) => m.categoryId));
  return {
    currency,
    kitchen: { name: out.name, openingHours: out.opening_hours || null, isOpen: Boolean(out.is_active) },
    categories: categories.filter((c) => used.has(c.id)).map(toCategory),
    items: menu,
  };
}

export async function guestOrders({ stayId }) {
  if (!stayId) return [];
  const out = await outlet();
  return withItems(await RS.ordersForStay(stayId, out.id), toGuestOrder);
}

/** Prices the order from the menu, adds it to the stay's bill and sends it to the kitchen. */
export async function placeGuestOrder({ stayId, roomId, roomNumber }, { items, notes, deliveryTime }) {
  if (!stayId || !roomId) throw badRequest('You must be checked into a room to order room service.');
  const stay = await Stay.findById(stayId);
  if (!stay || stay.status !== 'checked_in') throw badRequest('Room service is available once you are checked in.');
  const out = await outlet();
  if (!out.is_active) throw badRequest('The kitchen is closed right now. Please try again later.');

  const merged = new Map();
  for (const { menuItemId, quantity, note } of items) {
    const prev = merged.get(menuItemId);
    merged.set(menuItemId, { quantity: (prev?.quantity || 0) + quantity, note: [prev?.note, note].filter(Boolean).join('; ') });
  }
  const menu = new Map((await RS.findMenuItemsByIds(out.id, [...merged.keys()])).map((m) => [m.id, m]));

  let subtotal = 0;
  let tax = 0;
  const lines = [];
  for (const [menuItemId, { quantity, note }] of merged) {
    const m = menu.get(menuItemId);
    if (!m || !m.is_available) throw badRequest('Something in your order is no longer available. Please refresh the menu.');
    if (quantity > 20) throw badRequest(`You can order up to 20 × ${m.name}.`);
    const lineTotal = money(Number(m.price) * quantity);
    subtotal += lineTotal;
    tax += lineTotal * (Number(m.tax_rate ?? DEFAULT_TAX_RATE) / 100);
    lines.push({ menu_item_id: m.id, item_name: m.name, quantity, unit_price: money(m.price), total_price: lineTotal, special_instructions: note ? note.slice(0, 255) : null, status: 'pending' });
  }
  subtotal = money(subtotal);
  tax = money(tax);

  const orderId = await transaction(async (trx) => {
    const fields = {
      outlet_id: out.id,
      stay_id: stay.id,
      room_id: roomId,
      order_number: `RS-${Date.now().toString(36).toUpperCase()}${randomBytes(1).toString('hex').toUpperCase()}`,
      order_type: 'room_service',
      table_or_room: `Room ${roomNumber || ''}`.trim(),
      status: 'sent_to_kitchen',
      source: 'guest',
      delivery_time: deliveryTime || null,
      subtotal,
      tax_amount: tax,
      total_amount: money(subtotal + tax),
      payment_status: 'unpaid',
      notes: notes ? notes.slice(0, 300) : null,
    };
    const id = await Pos.createOrder(fields, trx);
    for (const line of lines) await Pos.addOrderItem({ ...line, order_id: id }, trx);
    await postOrderToFolio({ ...fields, id }, stay, null, trx, { complete: false });
    return id;
  });

  const [row, orderLines, { booking_currency: currency }] = await Promise.all([RS.findOrder(orderId), RS.itemsForOrders([orderId]), getSettings()]);
  announce('created', toStaffOrder(row, orderLines, currency));
  return toGuestOrder(row, orderLines, currency);
}

/** The guest can cancel until the kitchen starts preparing; the charge comes off their bill. */
export async function cancelGuestOrder({ stayId }, orderId) {
  const row = await RS.findOrder(orderId);
  if (!row || row.stay_id !== stayId) throw notFound('Order');
  if (row.status !== 'sent_to_kitchen') throw conflict('The kitchen has already started on this order. Please call room service to change it.');
  await voidOrder(orderId, { reason: 'Cancelled by guest' }, null);
  return (await guestOrders({ stayId })).find((o) => o.id === Number(orderId));
}

/* ---- kitchen / staff ------------------------------------------------------------------ */

/** Live queue (not yet delivered) plus today's delivered and cancelled orders. */
export async function listOrders({ scope = 'active' } = {}) {
  const out = await outlet();
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const rows = scope === 'active' ? await RS.listOrders(out.id, { statuses: ACTIVE }) : await RS.listOrders(out.id, { since, limit: 200 });
  return withItems(rows, toStaffOrder);
}

export const getOrder = (id) => staffOrder(id);

/** Moves an order along the kitchen flow (Received → Preparing → On the way → Delivered). */
export async function setStatus(id, status) {
  if (!ORDER_FLOW.includes(status)) throw badRequest('Unknown status');
  const row = await RS.findOrder(id);
  if (!row) throw notFound('Order');
  if (row.status === 'voided') throw conflict('This order was cancelled.');
  await RS.updateOrder(id, { status });
  const order = await staffOrder(id);
  announce('updated', order);
  return order;
}

/** Records that the kitchen ticket was printed (first print only). */
export async function markPrinted(id) {
  const row = await RS.findOrder(id);
  if (!row) throw notFound('Order');
  if (!row.printed_at) await RS.updateOrder(id, { printed_at: new Date() });
  return staffOrder(id);
}

/** Cancels an order. If it was on the guest's bill, a matching credit is posted to the same bill. */
export async function voidOrder(id, { reason } = {}, staffId) {
  const row = await RS.findOrder(id);
  if (!row) throw notFound('Order');
  if (row.status === 'voided') throw conflict('This order is already cancelled.');

  await transaction(async (trx) => {
    if (row.payment_status === 'posted_to_room') {
      const charge = await trx('folio_charges').where({ reference_id: String(row.id), charge_type: 'pos_fnb' }).orderBy('id').first();
      const folio = charge ? await trx('folios').where({ id: charge.folio_id }).first() : null;
      if (folio && folio.status !== 'open') throw conflict('This bill is already settled. Refund the guest at the front desk instead.');
      if (folio) {
        await Folio.addCharge(
          {
            folio_id: folio.id,
            charge_type: 'pos_fnb',
            description: `Cancelled - Order #${row.order_number}${reason ? ` (${String(reason).slice(0, 80)})` : ''}`,
            amount: -money(row.subtotal),
            tax_amount: -money(row.tax_amount),
            reference_id: String(row.id),
            posted_by_staff_id: staffId || null,
            created_at: new Date(),
          },
          trx,
        );
        await Folio.increaseBalance(folio.id, -money(row.total_amount), trx);
      }
    }
    await RS.updateOrder(id, { status: 'voided', payment_status: 'voided' }, trx);
  });

  const order = await staffOrder(id);
  announce('updated', order);
  return order;
}

/* ---- menu management ------------------------------------------------------------------- */

export async function adminMenu() {
  const out = await outlet();
  const [{ booking_currency: currency }, categories, items] = await Promise.all([getSettings(), RS.categories(out.id), RS.menuItems(out.id)]);
  return { currency, outlet: { id: out.id, name: out.name, openingHours: out.opening_hours, isActive: Boolean(out.is_active) }, categories: categories.map(toCategory), items: items.map(toMenuItem) };
}

export async function createCategory({ name, section = 'food', displayOrder = 0 }) {
  const out = await outlet();
  const id = await RS.createCategory({ outlet_id: out.id, name, section, display_order: displayOrder, is_active: true });
  return toCategory(await RS.findCategory(id));
}

export async function updateCategory(id, { name, section, displayOrder, isActive }) {
  const cat = await RS.findCategory(id);
  if (!cat) throw notFound('Category');
  await RS.updateCategory(id, { ...(name !== undefined && { name }), ...(section !== undefined && { section }), ...(displayOrder !== undefined && { display_order: displayOrder }), ...(isActive !== undefined && { is_active: isActive }) });
  return toCategory(await RS.findCategory(id));
}

/** Items in the category stay on the menu without a category. */
export async function deleteCategory(id) {
  const cat = await RS.findCategory(id);
  if (!cat) throw notFound('Category');
  await RS.deleteCategory(id);
}

const newSku = () => `RS-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;

const itemFields = (b) => ({
  ...(b.name !== undefined && { name: b.name }),
  ...(b.description !== undefined && { description: b.description || null }),
  ...(b.price !== undefined && { price: money(b.price) }),
  ...(b.taxRate !== undefined && { tax_rate: b.taxRate }),
  ...(b.categoryId !== undefined && { category_id: b.categoryId || null }),
  ...(b.imageUrl !== undefined && { image_url: b.imageUrl || null }),
  ...(b.dietaryTags !== undefined && { dietary_tags: JSON.stringify(b.dietaryTags || []) }),
  ...(b.isAvailable !== undefined && { is_available: b.isAvailable }),
});

async function menuItem(id) {
  const out = await outlet();
  const row = (await RS.menuItems(out.id)).find((m) => m.id === Number(id));
  if (!row) throw notFound('Menu item');
  return toMenuItem(row);
}

export async function createItem(body) {
  const out = await outlet();
  const id = await RS.createMenuItem({ outlet_id: out.id, sku: newSku(), is_available: true, tax_rate: DEFAULT_TAX_RATE, ...itemFields(body) });
  return menuItem(id);
}

export async function updateItem(id, body) {
  const row = await RS.findMenuItem(id);
  if (!row) throw notFound('Menu item');
  await RS.updateMenuItem(id, itemFields(body));
  return menuItem(id);
}

/** Past orders keep the item's name and price; only the menu entry goes. */
export async function deleteItem(id) {
  const row = await RS.findMenuItem(id);
  if (!row) throw notFound('Menu item');
  await RS.deleteMenuItem(id);
}

export const uploadPhoto = (dataUrl) => uploadRoomPhoto(dataUrl, 'menu');

/**
 * Adds or updates many items at once (from a spreadsheet). Categories are created by name as needed;
 * an item with the same name as an existing one is updated. Returns counts.
 */
export async function importMenu({ rows }) {
  const out = await outlet();
  const cats = new Map((await RS.categories(out.id)).map((c) => [`${c.section}:${c.name.toLowerCase()}`, c.id]));
  let created = 0;
  let updated = 0;
  for (const r of rows) {
    const section = r.section || 'food';
    const catName = (r.category || (section === 'drinks' ? 'Drinks' : 'Food')).trim();
    const key = `${section}:${catName.toLowerCase()}`;
    if (!cats.has(key)) cats.set(key, await RS.createCategory({ outlet_id: out.id, name: catName, section, display_order: cats.size, is_active: true }));
    const fields = itemFields({
      name: r.name,
      description: r.description,
      price: r.price,
      taxRate: r.taxRate,
      categoryId: cats.get(key),
      isAvailable: r.isAvailable ?? true,
      ...(r.imageUrl !== undefined && { imageUrl: r.imageUrl }),
    });
    const existing = await RS.findMenuItemByName(out.id, r.name);
    if (existing) {
      await RS.updateMenuItem(existing.id, fields);
      updated += 1;
    } else {
      await RS.createMenuItem({ outlet_id: out.id, sku: newSku(), tax_rate: DEFAULT_TAX_RATE, ...fields });
      created += 1;
    }
  }
  return { created, updated };
}
