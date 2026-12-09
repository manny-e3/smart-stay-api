import { z } from 'zod';
import { pageQuery, csvEnum, boolish } from './common.validator.js';

/** Stock movement types staff can record by hand ('guest_issue' is only written when delivering a guest request). */
export const MANUAL_TRANSACTION_TYPES = ['purchase_intake', 'room_refill', 'minibar_refill', 'wastage', 'adjustment'];
export const TRANSACTION_TYPES = [...MANUAL_TRANSACTION_TYPES, 'guest_issue'];

const id = z.coerce.number().int().positive();
const money = z.coerce.number().min(0).max(99_999_999);
const level = z.coerce.number().int().min(0).max(1_000_000);
const optionalText = (max) => z.string().trim().max(max).optional().nullable();

export const itemIdParam = z.object({ id });
export const roomIdParam = z.object({ roomId: id });

/** POST /admin/inventory/categories */
export const createCategoryBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: optionalText(255),
});

/** GET /admin/inventory/items */
export const listItemsQuery = z.object({
  categoryId: id.optional(),
  lowStock: boolish.optional(),
  status: z.enum(['active', 'inactive', 'all']).default('active'),
  search: z.string().trim().max(120).optional(),
});

const itemFields = {
  categoryId: id.nullable().optional(),
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().min(1).max(30),
  parLevel: level,
  minReorderLevel: level,
  unitCost: money,
  location: optionalText(100),
  guestRequestable: z.boolean(),
  guestMaxQty: z.coerce.number().int().min(1).max(100),
};

/** POST /admin/inventory/items */
export const createItemBody = z.object({
  sku: z.string().trim().min(1).max(60),
  ...itemFields,
  unit: itemFields.unit.default('pcs'),
  parLevel: level.default(20),
  minReorderLevel: level.default(5),
  unitCost: money.default(0),
  currentStock: level.default(0),
  guestRequestable: z.boolean().default(false),
  guestMaxQty: itemFields.guestMaxQty.default(5),
});

/** PATCH /admin/inventory/items/:id (stock is changed with transactions, not here) */
export const updateItemBody = z
  .object({
    sku: z.string().trim().min(1).max(60).optional(),
    ...Object.fromEntries(Object.entries(itemFields).map(([k, v]) => [k, v.optional()])),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to update' });

/**
 * POST /admin/inventory/transactions
 * quantity: a positive amount for intake / issue / wastage; for 'adjustment' a signed change (+3 / -2).
 */
export const recordTransactionBody = z
  .object({
    itemId: id,
    type: z.enum(MANUAL_TRANSACTION_TYPES),
    quantity: z.coerce.number().int().refine((n) => n !== 0, 'Quantity cannot be zero'),
    unitCost: money.optional(),
    roomId: id.nullable().optional(),
    notes: optionalText(300),
  })
  .refine((b) => b.type === 'adjustment' || b.quantity > 0, { message: 'Quantity must be positive', path: ['quantity'] });

/** GET /admin/inventory/transactions */
export const listTransactionsQuery = z.object({
  itemId: id.optional(),
  type: csvEnum(TRANSACTION_TYPES).optional(),
  ...pageQuery,
});

/** POST /admin/inventory/rooms/:roomId/minibar-restock */
export const minibarRestockBody = z.object({
  items: z
    .array(
      z.object({
        itemId: id,
        consumedQty: z.coerce.number().int().min(1).max(1000).default(1),
        chargeGuest: z.boolean().optional(),
      }),
    )
    .min(1),
});
