import * as settingsService from '../services/settings.service.js';

/** GET /admin/settings */
export async function get(req, res) {
  res.json({ success: true, data: await settingsService.getSettings(req.hotelId ?? 1) });
}

/** GET /admin/settings/role-access (available to any authenticated staff member) */
export async function roleAccess(req, res) {
  const settings = await settingsService.getSettings(req.hotelId ?? 1);
  res.json({
    success: true,
    data: {
      roleAccess: settings.role_access || {},
      customRoles: Array.isArray(settings.custom_roles) ? settings.custom_roles : [],
    },
  });
}

/** PUT /admin/settings */
export async function update(req, res) {
  const data = await settingsService.updateSettings(req.valid.body, { staffId: req.staff.id, hotelId: req.hotelId ?? 1, ip: req.ip });
  res.json({ success: true, data });
}
