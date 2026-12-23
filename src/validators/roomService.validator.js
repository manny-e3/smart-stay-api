import { z } from 'zod';

/* ---- Guest app ---- */

/** POST /guest/dining/orders */
export const guestOrderBody = z.object({
  items: z
    .array(
      z.object({
        menuItemId: z.number().int().positive(),
        quantity: z.number().int().min(1).max(20),
        note: z.string().trim().max(120).optional(),
      }),
    )
    .min(1, 'Add at least one item')
    .max(30),
  notes: z.string().trim().max(300).optional(),
  deliveryTime: z.string().trim().max(60).optional(),
});

/* ---- Kitchen ---- */

export const listOrdersQuery = z.object({ scope: z.enum(['active', 'today']).default('active') });

export const statusBody = z.object({ status: z.enum(['sent_to_kitchen', 'preparing', 'on_the_way', 'served']) });

export const voidBody = z.object({ reason: z.string().trim().max(120).optional() });

/* ---- Menu ---- */

const section = z.enum(['food', 'drinks']);
const price = z.coerce.number().min(0).max(100_000_000);
const taxRate = z.coerce.number().min(0).max(100);

export const categoryBody = z.object({
  name: z.string().trim().min(1).max(80),
  section: section.default('food'),
  displayOrder: z.number().int().min(0).max(999).optional(),
});

export const categoryUpdateBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    section,
    displayOrder: z.number().int().min(0).max(999),
    isActive: z.boolean(),
  })
  .partial();

// Photos: a URL returned by POST /admin/room-service/menu/photo (under /uploads) or a full https URL
const imageUrl = z
  .string()
  .trim()
  .max(300)
  .refine((u) => u === '' || u.startsWith('/uploads/') || /^https:\/\//i.test(u), 'Use an uploaded photo or an https:// link')
  .nullable();

const itemShape = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable(),
  price,
  taxRate,
  categoryId: z.number().int().positive().nullable(),
  imageUrl,
  dietaryTags: z.array(z.string().trim().min(1).max(30)).max(8),
  isAvailable: z.boolean(),
};

export const itemBody = z.object(itemShape).partial().required({ name: true, price: true });
export const itemUpdateBody = z.object(itemShape).partial();

export const photoBody = z.object({ dataUrl: z.string().min(30).max(12_000_000) });

/** POST /admin/room-service/menu/import: rows read from a CSV in the browser. */
export const importBody = z.object({
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        category: z.string().trim().max(80).optional(),
        section: section.optional(),
        description: z.string().trim().max(500).optional(),
        price,
        taxRate: taxRate.optional(),
        isAvailable: z.boolean().optional(),
        imageUrl: imageUrl.optional(),
      }),
    )
    .min(1, 'The file has no menu items')
    .max(500),
});
