import * as hotels from '../services/hotels.service.js';

export async function overview(req, res) {
  const data = await hotels.getPlatformOverview();
  res.json({ success: true, data });
}

export async function list(req, res) {
  const result = await hotels.listHotels(req.valid.query);
  res.json({ success: true, ...result });
}

export async function getOne(req, res) {
  const data = await hotels.getHotel(req.valid.params.id);
  res.json({ success: true, data });
}

export async function create(req, res) {
  const data = await hotels.onboardHotel(req.valid.body, req.staff, req.ip);
  res.status(201).json({ success: true, data });
}

export async function update(req, res) {
  const data = await hotels.updateHotel(req.valid.params.id, req.valid.body, req.staff, req.ip);
  res.json({ success: true, data });
}

export async function admins(req, res) {
  res.json({ success: true, data: await hotels.listPlatformAdmins() });
}

export async function hardware(req, res) {
  res.json({ success: true, data: await hotels.listPlatformHardware() });
}

export async function audit(req, res) {
  res.json({ success: true, data: await hotels.listPlatformAudit(req.query) });
}
