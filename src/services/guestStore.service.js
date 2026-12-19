import { db } from '../config/db.js';
import { badRequest } from '../utils/errors.js';
import { listGuestRequestable } from './inventory.service.js';
import { createGuestRequest, getGuestRequest } from './requests.service.js';

/**
 * Store items guests can ask for in the app (toiletries, towels, snacks…).
 * Staff choose which inventory items are requestable in the admin; stock is deducted when the
 * request is marked done (see requests.service issueRequestItems).
 */

const toItem = (r) => ({ id: r.id, name: r.name, unit: r.unit, category: r.category_name ?? null, maxQty: Number(r.max_qty) });

export async function listItems(hotelId = null) {
  return (await listGuestRequestable(db, hotelId)).map(toItem);
}

/** body: { items: [{ itemId, quantity }], note? } — needs an active room. */
export async function requestItems({ roomId, stayId, guestId }, { items, note }) {
  if (!roomId || !stayId) throw badRequest('You must be checked into a room to request items.');

  const available = new Map((await listGuestRequestable()).map((r) => [r.id, toItem(r)]));
  const merged = new Map();
  for (const { itemId, quantity } of items) merged.set(itemId, (merged.get(itemId) || 0) + quantity);

  const lines = [];
  for (const [itemId, quantity] of merged) {
    const item = available.get(itemId);
    if (!item) throw badRequest('One of the items is no longer available. Please refresh the list.');
    if (quantity > item.maxQty) throw badRequest(`You can request up to ${item.maxQty} × ${item.name}.`);
    lines.push({ item, quantity });
  }

  const summary = lines.map((l) => `${l.quantity}× ${l.item.name}`).join(', ');
  const description = `Store items: ${summary}${note ? ` — ${note}` : ''}`.slice(0, 1000);
  const request = await createGuestRequest({ roomId, stayId, guestId, category: 'amenities', description, priority: 'normal' });

  await db('request_items').insert(lines.map((l) => ({ request_id: request.id, item_id: l.item.id, quantity: l.quantity })));
  return getGuestRequest(stayId, request.id);
}
