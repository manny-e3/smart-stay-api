import { z } from 'zod';

export const providerParam = z.object({ provider: z.enum(['paystack', 'flutterwave']) });

/** PUT /admin/payments/gateways/:provider — omitted or empty secrets keep the saved value. */
export const updateGatewayBody = z
  .object({
    enabled: z.boolean().optional(),
    publicKey: z.string().trim().max(255).optional(),
    secretKey: z.string().trim().max(255).optional(),
    webhookSecret: z.string().trim().max(255).optional(),
  })
  .strict();

/** POST /admin/payments/gateways/:provider/test — test typed-in key, else the saved one. */
export const testGatewayBody = z.object({ secretKey: z.string().trim().max(255).optional() }).strict();

/** PUT /admin/payments/settings */
export const paymentSettingsBody = z
  .object({
    currency: z.enum(['NGN', 'USD', 'GHS', 'KES', 'ZAR', 'EUR', 'GBP', 'XOF', 'UGX', 'TZS', 'RWF']).optional(),
    payAtHotelEnabled: z.boolean().optional(),
  })
  .strict();

/** GET /admin/payments/transactions */
export const transactionsQuery = z.object({
  status: z.string().trim().max(20).optional(),
  provider: z.string().trim().max(20).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
