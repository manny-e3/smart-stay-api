import fs from 'node:fs';
import { notFound } from '../utils/errors.js';
import * as guestsService from '../services/guests.service.js';

const actor = (req) => ({ type: 'staff', id: req.staff.id, hotelId: req.hotelId ?? null, ip: req.ip });

/** GET /admin/guests */
export async function list(req, res) {
  res.json({ success: true, data: await guestsService.listGuests({ ...req.valid.query, hotelId: req.hotelId ?? null }) });
}

/** GET /admin/guests/:id */
export async function detail(req, res) {
  res.json({ success: true, data: await guestsService.getGuest(req.valid.params.id, req.hotelId ?? null) });
}

/** POST /admin/guests */
export async function create(req, res) {
  res.status(201).json({ success: true, data: await guestsService.createGuest(req.valid.body, actor(req)) });
}

/** PATCH /admin/guests/:id */
export async function update(req, res) {
  res.json({ success: true, data: await guestsService.updateGuest(req.valid.params.id, req.valid.body, actor(req)) });
}

/** POST /admin/guests/:id/anonymise */
export async function anonymise(req, res) {
  res.json({ success: true, data: await guestsService.anonymizeGuest(req.valid.params.id, actor(req)) });
}

/** GET /media/guest-ids/:id?exp=&sig= — the guest's ID photo behind a signed, expiring link (from GET /admin/guests/:id). */
export async function idDocument(req, res) {
  const { file, contentType } = await guestsService.getSignedIdDocument(req.valid.params.id, req.query);
  if (!fs.existsSync(file)) throw notFound('ID document');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(file).pipe(res);
}
