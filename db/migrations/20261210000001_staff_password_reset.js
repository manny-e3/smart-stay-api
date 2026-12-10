/**
 * Migration: staff password reset by email link.
 * Only a SHA-256 hash of the one-time token is stored; it expires after 30 minutes.
 */

export async function up(knex) {
  if (!(await knex.schema.hasColumn('staff', 'reset_token_hash'))) {
    await knex.schema.alterTable('staff', (t) => {
      t.string('reset_token_hash', 64).nullable().unique();
      t.datetime('reset_expires_at', { precision: 3 }).nullable();
    });
  }
}

export async function down(knex) {
  if (await knex.schema.hasColumn('staff', 'reset_token_hash')) {
    await knex.schema.alterTable('staff', (t) => {
      t.dropUnique(['reset_token_hash']);
      t.dropColumn('reset_token_hash');
      t.dropColumn('reset_expires_at');
    });
  }
}
