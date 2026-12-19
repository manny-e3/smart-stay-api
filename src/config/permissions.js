export const HOTEL_ROLES = ['service', 'maintenance', 'front_desk', 'manager', 'admin'];
export const ROLES = [...HOTEL_ROLES, 'super_admin'];

/** Single source of truth for which roles can do what. Routes and tests both read it. */
export const PERMISSIONS = {
  'platform:manage': ['super_admin'],
  'board:read': HOTEL_ROLES,
  'requests:read': ['service', 'manager', 'admin'],
  'requests:write': ['service', 'manager', 'admin'],
  'alerts:read': ['maintenance', 'manager', 'admin'],
  'alerts:resolve': ['maintenance', 'manager', 'admin'],
  'feedback:read': ['manager', 'admin'],
  'staff:manage': ['admin'],
  'settings:manage': ['admin'],
  'mapping:manage': ['admin'],
  'audit:read': ['manager', 'admin'],
  'rules:manage': ['admin'],
  'energy:read': ['manager', 'admin'],
  // Guests and bookings
  'stays:read': ['front_desk', 'manager', 'admin'],
  'stays:write': ['front_desk', 'manager', 'admin'],
  'guests:anonymize': ['admin'],
  'pms:manage': ['admin'],
  // Online payment gateways (keys, on/off) and the payments list
  'payments:manage': ['admin'],
  'payments:read': ['manager', 'admin'],
  // Room type prices and discounts for app bookings
  'rates:manage': ['manager', 'admin'],
  // Store inventory: view stock, record stock movements (issue/refill/wastage), manage the catalog
  'inventory:read': HOTEL_ROLES,
  'inventory:stock': ['service', 'maintenance', 'manager', 'admin'],
  'inventory:manage': ['manager', 'admin'],
  // Room service: the kitchen's order queue, and editing the food & drinks menu
  'roomservice:read': ['service', 'front_desk', 'manager', 'admin'],
  'roomservice:write': ['service', 'front_desk', 'manager', 'admin'],
  'menu:manage': ['manager', 'admin'],
};

export const can = (role, permission) => PERMISSIONS[permission]?.includes(role) ?? false;
export const rolesFor = (permission) => PERMISSIONS[permission] ?? [];
