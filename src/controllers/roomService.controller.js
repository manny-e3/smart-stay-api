import * as roomService from '../services/roomService.service.js';

/** Room service: guest ordering (/guest/dining), the kitchen queue and the menu (/admin/room-service). */

/* ---- Guest app ---- */

/** GET /guest/dining/menu */
export async function guestMenu(req, res) {
  res.json({ success: true, data: await roomService.guestMenu(req.guest.hotelId ?? null) });
}

/** GET /guest/dining/orders */
export async function guestOrders(req, res) {
  res.json({ success: true, data: await roomService.guestOrders(req.guest) });
}

/** POST /guest/dining/orders */
export async function placeOrder(req, res) {
  res.status(201).json({ success: true, data: await roomService.placeGuestOrder(req.guest, req.valid.body), message: 'Your order is with the kitchen and has been added to your room bill.' });
}

/** POST /guest/dining/orders/:id/cancel */
export async function cancelOrder(req, res) {
  res.json({ success: true, data: await roomService.cancelGuestOrder(req.guest, req.valid.params.id), message: 'Order cancelled and removed from your bill.' });
}

/* ---- Kitchen ---- */

/** GET /admin/room-service/orders?scope=active|today */
export async function listOrders(req, res) {
  res.json({ success: true, data: await roomService.listOrders(req.valid.query) });
}

/** GET /admin/room-service/orders/:id */
export async function getOrder(req, res) {
  res.json({ success: true, data: await roomService.getOrder(req.valid.params.id) });
}

/** PATCH /admin/room-service/orders/:id/status */
export async function setStatus(req, res) {
  res.json({ success: true, data: await roomService.setStatus(req.valid.params.id, req.valid.body.status) });
}

/** POST /admin/room-service/orders/:id/printed */
export async function printed(req, res) {
  res.json({ success: true, data: await roomService.markPrinted(req.valid.params.id) });
}

/** POST /admin/room-service/orders/:id/void */
export async function voidOrder(req, res) {
  res.json({ success: true, data: await roomService.voidOrder(req.valid.params.id, req.valid.body, req.staff?.id), message: 'Order cancelled. Any room charge was reversed.' });
}

/* ---- Menu ---- */

/** GET /admin/room-service/menu */
export async function menu(req, res) {
  res.json({ success: true, data: await roomService.adminMenu() });
}

export async function createCategory(req, res) {
  res.status(201).json({ success: true, data: await roomService.createCategory(req.valid.body) });
}

export async function updateCategory(req, res) {
  res.json({ success: true, data: await roomService.updateCategory(req.valid.params.id, req.valid.body) });
}

export async function deleteCategory(req, res) {
  await roomService.deleteCategory(req.valid.params.id);
  res.json({ success: true });
}

export async function createItem(req, res) {
  res.status(201).json({ success: true, data: await roomService.createItem(req.valid.body) });
}

export async function updateItem(req, res) {
  res.json({ success: true, data: await roomService.updateItem(req.valid.params.id, req.valid.body) });
}

export async function deleteItem(req, res) {
  await roomService.deleteItem(req.valid.params.id);
  res.json({ success: true });
}

/** POST /admin/room-service/menu/photo { dataUrl } → { url } */
export async function uploadPhoto(req, res) {
  res.json({ success: true, data: await roomService.uploadPhoto(req.valid.body.dataUrl) });
}

/** POST /admin/room-service/menu/import { rows } */
export async function importMenu(req, res) {
  const result = await roomService.importMenu(req.valid.body);
  res.json({ success: true, data: result, message: `${result.created} added, ${result.updated} updated` });
}
