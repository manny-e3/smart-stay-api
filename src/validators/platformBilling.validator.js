import { z } from 'zod';
import { idParam } from './common.validator.js';

export const planIdParam = idParam;
export const hotelIdParam = z.object({ hotelId: z.coerce.number().int().positive() });
export const providerParam = z.object({ provider: z.enum(['paystack', 'flutterwave']) });

export const createPlanBody = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]+$/, 'Code must contain only lowercase letters, numbers, hyphens, and underscores')
    .min(2)
    .max(40),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  priceMonthly: z.coerce.number().min(0),
  currency: z.string().trim().toUpperCase().min(3).max(10).default('NGN'),
  maxRooms: z.coerce.number().int().min(1).max(100000).default(50),
  maxStaff: z.coerce.number().int().min(1).max(100000).default(25),
  features: z.array(z.string().trim().min(1).max(120)).default([]),
  isActive: z.boolean().default(true),
});

export const updatePlanBody = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    priceMonthly: z.coerce.number().min(0).optional(),
    currency: z.string().trim().toUpperCase().min(3).max(10).optional(),
    maxRooms: z.coerce.number().int().min(1).max(100000).optional(),
    maxStaff: z.coerce.number().int().min(1).max(100000).optional(),
    features: z.array(z.string().trim().min(1).max(120)).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

export const updateSubscriberBody = z.object({
  planId: z.coerce.number().int().positive(),
  status: z.enum(['active', 'trialing', 'past_due', 'canceled']).default('active'),
  billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
});

export const createTransactionBody = z.object({
  hotelId: z.coerce.number().int().positive(),
  planId: z.coerce.number().int().positive().optional(),
  provider: z.enum(['paystack', 'flutterwave', 'manual']).default('manual'),
  reference: z.string().trim().min(3).max(120).optional(),
  amount: z.coerce.number().positive(),
  currency: z.string().trim().toUpperCase().min(3).max(10).default('NGN'),
  status: z.enum(['pending', 'paid', 'failed', 'refunded']).default('paid'),
  notes: z.string().trim().max(500).optional(),
});

export const updatePlatformGatewayBody = z.object({
  enabled: z.boolean(),
  publicKey: z.string().trim().max(255).optional().default(''),
  secretKey: z.string().trim().max(500).optional().default(''),
  webhookSecret: z.string().trim().max(500).optional().default(''),
});
