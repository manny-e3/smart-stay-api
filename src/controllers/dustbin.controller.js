import * as dustbinService from '../services/dustbin.service.js';

export async function getDustbins(req, res) {
  const data = await dustbinService.listDustbins(req.hotelId ?? null);
  res.json({ success: true, data });
}

export async function postRegisterDustbin(req, res) {
  const data = await dustbinService.registerDustbin(req.body || {}, req.hotelId ?? 1);
  res.status(201).json({ success: true, data });
}

export async function patchDustbin(req, res) {
  const data = await dustbinService.updateDustbin(req.params.id, req.body || {});
  res.json({ success: true, data });
}

export async function postMarkEmptied(req, res) {
  const data = await dustbinService.markDustbinEmptied(req.params.id);
  res.json({ success: true, data });
}

export async function deleteDustbin(req, res) {
  const data = await dustbinService.deleteDustbin(req.params.id);
  res.json({ success: true, data });
}

export async function postTelemetry(req, res) {
  const data = await dustbinService.acceptDustbinTelemetry(req.body || {});
  res.json({ success: true, data });
}

