/**
 * Migration: payment_transactions — one row per online payment attempt (Paystack).
 *
 * A guest-app booking paid online is only turned into a stay once the payment is confirmed
 * (verify call or webhook), so abandoned checkouts never leave reservations behind.
 * `booking` holds the validated booking request until then; `result` holds what the guest
 * gets back once the booking is created.
 */

const ts = (knex, t, name, { nullable = false, defaultNow = true } = {}) => {
  const col = t.datetime(name, { precision: 3 });
  if (nullable) col.nullable();
  else col.notNullable();
  if (defaultNow) col.defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  return col;
};

export async function up(knex) {
  await knex.schema.createTable('payment_transactions', (t) => {
    t.increments('id');
    t.string('provider', 20).notNullable().defaultTo('paystack');
    t.string('reference', 100).notNullable().unique();
    t.string('purpose', 30).notNullable().defaultTo('booking');
    // pending -> paid -> fulfilled | failed | abandoned | refund_pending | refunded
    t.string('status', 20).notNullable().defaultTo('pending');
    t.integer('amount_minor').unsigned().notNullable(); // kobo / cents
    t.string('currency', 10).notNullable();
    t.string('email', 190).notNullable();
    t.text('booking').nullable(); // JSON: the validated booking request + price quote
    t.text('result').nullable(); // JSON: booking confirmation returned to the app
    t.integer('stay_id').unsigned().nullable().references('stays.id').onDelete('SET NULL');
    t.string('access_code', 100).nullable();
    t.string('authorization_url', 255).nullable();
    t.string('channel', 30).nullable();
    t.string('card_last4', 4).nullable();
    t.string('gateway_response', 255).nullable();
    t.string('failure_reason', 255).nullable();
    ts(knex, t, 'paid_at', { nullable: true, defaultNow: false });
    ts(knex, t, 'session_claimed_at', { nullable: true, defaultNow: false });
    ts(knex, t, 'created_at');
    ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
    t.index(['status', 'created_at']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('payment_transactions');
}
