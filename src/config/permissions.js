export const HOTEL_ROLES = [
  'service',
  'maintenance',
  'front_desk',
  'storekeeper',
  'accountant',
  'auditor',
  'manager',
  'admin',
];
export const ROLES = [...HOTEL_ROLES, 'super_admin'];

/** Single source of truth for which roles can do what. Routes and tests both read it. */
export const PERMISSIONS = {
  'platform:manage': ['super_admin'],
  'board:read': ['service', 'maintenance', 'front_desk', 'storekeeper', 'accountant', 'auditor', 'manager', 'admin'],
  'requests:read': ['service', 'front_desk', 'manager', 'admin'],
  'requests:write': ['service', 'front_desk', 'manager', 'admin'],
  'alerts:read': ['maintenance', 'manager', 'admin'],
  'alerts:resolve': ['maintenance', 'manager', 'admin'],
  'feedback:read': ['auditor', 'manager', 'admin'],
  // IT department / hotel admin handles all staff registration & system setup
  'staff:manage': ['admin'],
  'settings:manage': ['admin'],
  'mapping:manage': ['admin'],
  'audit:read': ['accountant', 'auditor', 'manager', 'admin'],
  'rules:manage': ['admin'],
  'energy:read': ['maintenance', 'auditor', 'manager', 'admin'],
  // Guests and bookings
  'stays:read': ['front_desk', 'accountant', 'auditor', 'manager', 'admin'],
  'stays:write': ['front_desk', 'manager', 'admin'],
  'guests:anonymize': ['admin'],
  'pms:manage': ['admin'],
  // Online payment gateways (keys, on/off) and the payments list
  'payments:manage': ['admin'],
  'payments:read': ['front_desk', 'accountant', 'auditor', 'manager', 'admin'],
  // Folio billing & daily financial transactions (Accounts & Auditor)
  'finance:read': ['front_desk', 'accountant', 'auditor', 'manager', 'admin'],
  'finance:write': ['front_desk', 'accountant', 'manager', 'admin'],
  // Room type prices and discounts for app bookings
  'rates:manage': ['manager', 'admin'],
  // Store department: Storekeepers can view, issue, and input/manage store items & procurement
  'inventory:read': ['service', 'maintenance', 'storekeeper', 'accountant', 'auditor', 'manager', 'admin'],
  'inventory:stock': ['service', 'maintenance', 'storekeeper', 'manager', 'admin'],
  'inventory:manage': ['storekeeper', 'manager', 'admin'],
  'procurement:read': ['storekeeper', 'accountant', 'auditor', 'manager', 'admin'],
  'procurement:write': ['storekeeper', 'manager', 'admin'],
  // Room service & POS outlets: outlet staff handle orders; IT/admin (& manager) input menu items
  'roomservice:read': ['service', 'front_desk', 'accountant', 'auditor', 'manager', 'admin'],
  'roomservice:write': ['service', 'front_desk', 'manager', 'admin'],
  'pos:read': ['service', 'accountant', 'auditor', 'manager', 'admin'],
  'pos:write': ['service', 'manager', 'admin'],
  'menu:manage': ['manager', 'admin'],
};

export const can = (role, permission) => PERMISSIONS[permission]?.includes(role) ?? false;
export const rolesFor = (permission) => PERMISSIONS[permission] ?? [];
