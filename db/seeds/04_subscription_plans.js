/**
 * Seeds default SaaS subscription plans (standard, pro, enterprise)
 * and ensures every existing hotel has a subscription row. Safe to run repeatedly.
 */

const PLANS = [
  {
    code: 'standard',
    name: 'Standard',
    description: 'Core rooms, front desk, guest mobile app, and IoT room controls.',
    price_monthly: 50000,
    currency: 'NGN',
    max_rooms: 30,
    max_staff: 15,
    features: JSON.stringify(['Rooms Board', 'Front Desk & Stays', 'Guest Mobile App', 'Room IoT Hubs']),
    is_active: true,
  },
  {
    code: 'pro',
    name: 'Pro',
    description: 'Adds POS, inventory, room service dining, energy analytics, and automation rules.',
    price_monthly: 120000,
    currency: 'NGN',
    max_rooms: 120,
    max_staff: 60,
    features: JSON.stringify(['Everything in Standard', 'POS & Room Service', 'Inventory & Procurement', 'Energy & Rules']),
    is_active: true,
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    description: 'Unlimited scale, PMS sync, custom integrations, and priority support.',
    price_monthly: 300000,
    currency: 'NGN',
    max_rooms: 1000,
    max_staff: 500,
    features: JSON.stringify(['Everything in Pro', 'PMS Sync & Webhooks', 'Central Dustbin Telemetry', 'Priority SLA']),
    is_active: true,
  },
];

export async function seed(knex) {
  for (const plan of PLANS) {
    await knex('subscription_plans').insert(plan).onConflict('code').ignore();
  }

  const plans = await knex('subscription_plans').select('id', 'code', 'price_monthly', 'currency');
  const byCode = new Map(plans.map((p) => [p.code, p]));
  const fallback = plans[0];
  if (!fallback) return;

  const hotels = await knex('hotels').select('id', 'plan');
  const now = new Date();
  const nextMonth = new Date(now.getTime() + 30 * 86_400_000);

  for (const h of hotels) {
    const existing = await knex('hotel_subscriptions').where({ hotel_id: h.id }).first('id');
    if (existing) continue;
    const p = byCode.get(h.plan) || fallback;
    await knex('hotel_subscriptions').insert({
      hotel_id: h.id,
      plan_id: p.id,
      status: 'active',
      billing_cycle: 'monthly',
      amount: p.price_monthly,
      currency: p.currency,
      current_period_start: now,
      current_period_end: nextMonth,
    });
  }

  console.log(`Seeded ${PLANS.length} subscription plans.`);
}
