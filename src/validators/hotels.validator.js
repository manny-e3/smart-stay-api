import { z } from 'zod';
import { idParam, pageQuery } from './common.validator.js';

export const hotelIdParam = idParam;

export const listHotelsQuery = z.object({
  ...pageQuery,
  status: z.enum(['active', 'suspended']).optional(),
  q: z.string().trim().max(100).optional(),
});

export const createHotelBody = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens')
    .min(2)
    .max(80)
    .optional(),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]+$/, 'Code must contain only letters, numbers, hyphens, and underscores')
    .min(2)
    .max(24)
    .optional(),
  plan: z.string().trim().min(2).max(40).default('standard'),
  contactEmail: z.string().trim().email().max(190).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(255).optional(),
  admin: z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(190),
    password: z.string().min(10).max(128),
  }),
});

export const updateHotelBody = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    status: z.enum(['active', 'suspended']).optional(),
    plan: z.string().trim().min(2).max(40).optional(),
    contactEmail: z.string().trim().email().max(190).nullable().optional(),
    contactPhone: z.string().trim().max(40).nullable().optional(),
    address: z.string().trim().max(255).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
