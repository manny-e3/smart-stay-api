/**
 * Platform subscription plans, hotel subscribers, platform transactions,
 * and platform-level payment gateway settings (Paystack, Flutterwave).
 */

const ts = (knex, t, name, { nullable = false, defaultNow = true } = {}) => {
  const col = t.datetime(name, { precision: 3 });
  if (nullable) col.nullable();
  else col.notNullable();
  if (defaultNow) col.defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  return col;
};

export async function up(knex) {
  if (!(await knex.schema.hasTable('subscription_plans'))) {
    await knex.schema.createTable('subscription_plans', (t) => {
      t.increments('id');
      t.string('code', 40).notNullable().unique();
      t.string('name', 120).notNullable();
      t.string('description', 500).nullable();
      t.decimal('price_monthly', 12, 2).notNullable().defaultTo(0);
      t.string('currency', 10).notNullable().defaultTo('NGN');
      t.integer('max_rooms').unsigned().notNullable().defaultTo(50);
      t.integer('max_staff').unsigned().notNullable().defaultTo(25);
      t.json('features').nullable();
      t.boolean('is_active').notNullable().defaultTo(true);
      ts(knex, t, 'created_at');
      ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
    });

    await knex('subscription_plans').insert([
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
    ]);
  }

  if (!(await knex.schema.hasTable('hotel_subscriptions'))) {
    await knex.schema.createTable('hotel_subscriptions', (t) => {
      t.increments('id');
      t.integer('hotel_id').unsigned().notNullable().unique().references('hotels.id').onDelete('CASCADE');
      t.integer('plan_id').unsigned().notNullable().references('subscription_plans.id');
      t.enu('status', ['active', 'trialing', 'past_due', 'canceled']).notNullable().defaultTo('active');
      t.enu('billing_cycle', ['monthly', 'yearly']).notNullable().defaultTo('monthly');
      t.decimal('amount', 12, 2).notNullable().defaultTo(0);
      t.string('currency', 10).notNullable().defaultTo('NGN');
      ts(knex, t, 'current_period_start');
      ts(knex, t, 'current_period_end', { nullable: true, defaultNow: false });
      ts(knex, t, 'created_at');
      ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
      t.index(['status']);
    });

    // Backfill subscriptions for existing hotels
    const plans = await knex('subscription_plans').select('id', 'code', 'price_monthly', 'currency');
    const byCode = new Map(plans.map((p) => [p.code, p]));
    const fallback = plans[0];
    const hotels = await knex('hotels').select('id', 'plan');
    const now = new Date();
    const nextMonth = new Date(now.getTime() + 30 * 86_400_000);
    for (const h of hotels) {
      const p = byCode.get(h.plan) || fallback;
      if (!p) continue;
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
  }

  if (!(await knex.schema.hasTable('platform_transactions'))) {
    await knex.schema.createTable('platform_transactions', (t) => {
      t.increments('id');
      t.integer('hotel_id').unsigned().notNullable().references('hotels.id').onDelete('CASCADE');
      t.integer('subscription_id').unsigned().nullable().references('hotel_subscriptions.id').onDelete('SET NULL');
      t.integer('plan_id').unsigned().nullable().references('subscription_plans.id').onDelete('SET NULL');
      t.string('provider', 30).notNullable().defaultTo('manual');
      t.string('reference', 120).notNullable().unique();
      t.decimal('amount', 12, 2).notNullable();
      t.string('currency', 10).notNullable().defaultTo('NGN');
      t.enu('status', ['pending', 'paid', 'failed', 'refunded']).notNullable().defaultTo('paid');
      t.string('notes', 500).nullable();
      ts(knex, t, 'paid_at', { nullable: true, defaultNow: false });
      ts(knex, t, 'created_at');
      t.index(['hotel_id', 'created_at']);
      t.index(['status', 'created_at']);
    });
  }

  if (!(await knex.schema.hasTable('platform_payment_gateways'))) {
    await knex.schema.createTable('platform_payment_gateways', (t) => {
      t.string('provider', 20).primary();
      t.boolean('enabled').notNullable().defaultTo(false);
      t.string('public_key', 255).nullable();
      t.text('secret_key_enc').nullable();
      t.text('webhook_secret_enc').nullable();
      t.integer('updated_by').unsigned().nullable().references('staff.id').onDelete('SET NULL');
      ts(knex, t, 'created_at');
      ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
    });
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('platform_payment_gateways');
  await knex.schema.dropTableIfExists('platform_transactions');
  await knex.schema.dropTableIfExists('hotel_subscriptions');
  await knex.schema.dropTableIfExists('subscription_plans');
}
