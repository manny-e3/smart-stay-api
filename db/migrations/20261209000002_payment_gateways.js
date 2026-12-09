/**
 * Migration: payment_gateways — admin-managed online payment providers (Paystack, Flutterwave).
 * Secret keys are stored encrypted (AES-256-GCM, utils/crypto.js) and never returned by the API.
 * Also records the provider's own transaction id, which Flutterwave needs for refunds.
 */

const ts = (knex, t, name) => t.datetime(name, { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));

export async function up(knex) {
  await knex.schema.createTable('payment_gateways', (t) => {
    t.string('provider', 20).primary(); // paystack | flutterwave
    t.boolean('enabled').notNullable().defaultTo(false);
    t.string('public_key', 255).nullable();
    t.text('secret_key_enc').nullable();
    t.text('webhook_secret_enc').nullable(); // Flutterwave "secret hash"
    t.integer('updated_by').unsigned().nullable().references('staff.id').onDelete('SET NULL');
    ts(knex, t, 'created_at');
    ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
  });

  if (!(await knex.schema.hasColumn('payment_transactions', 'provider_transaction_id'))) {
    await knex.schema.alterTable('payment_transactions', (t) => {
      t.string('provider_transaction_id', 100).nullable();
      t.index(['provider', 'created_at']);
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('payment_transactions', 'provider_transaction_id')) {
    await knex.schema.alterTable('payment_transactions', (t) => {
      t.dropIndex(['provider', 'created_at']);
      t.dropColumn('provider_transaction_id');
    });
  }
  await knex.schema.dropTableIfExists('payment_gateways');
}
