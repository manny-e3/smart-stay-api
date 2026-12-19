import * as inventoryService from '../services/inventory.service.js';

const staffId = (req) => req.staff?.id;

/** GET /admin/inventory/categories */
export async function categories(req, res) {
  res.json({ success: true, data: await inventoryService.listCategories() });
}

/** POST /admin/inventory/categories */
export async function createCategory(req, res) {
  res.status(201).json({ success: true, data: await inventoryService.createCategory(req.valid.body) });
}

/** GET /admin/inventory/items?categoryId=&lowStock=true&status=active|inactive|all&search= */
export async function listItems(req, res) {
  res.json({ success: true, data: await inventoryService.listItems({ ...req.valid.query, hotelId: req.hotelId ?? null }) });
}

/** POST /admin/inventory/items */
export async function createItem(req, res) {
  res.status(201).json({ success: true, data: await inventoryService.createItem(req.valid.body) });
}

/** PATCH /admin/inventory/items/:id */
export async function updateItem(req, res) {
  res.json({ success: true, data: await inventoryService.updateItem(req.valid.params.id, req.valid.body) });
}

/** GET /admin/inventory/transactions?itemId=&type=&page=&limit= */
export async function listTransactions(req, res) {
  res.json({ success: true, data: await inventoryService.listTransactions(req.valid.query) });
}

/** POST /admin/inventory/transactions */
export async function recordTransaction(req, res) {
  const body = req.valid.body;
  const newStock = await inventoryService.recordTransaction(body, staffId(req));
  res.json({ success: true, message: `Inventory adjusted. New stock: ${newStock}`, data: { itemId: body.itemId, currentStock: newStock } });
}

/** POST /admin/inventory/rooms/:roomId/minibar-restock */
export async function restockMinibar(req, res) {
  const room = await inventoryService.restockMinibar(req.valid.params.roomId, req.valid.body, staffId(req));
  res.json({ success: true, message: `Minibar for Room ${room.number} restocked and updated.` });
}
