/**
 * Migration: guest onboarding details and room type discounts.
 *  - guests: state, nationality and an identity document (stored privately; only the storage key is kept here).
 *    Guests must have an ID on file before they can book in the app.
 *  - room_types: discount_percent, set by the admin and applied to app bookings.
 */

export async function up(knex) {
  const guestCols = {
    state: (t) => t.string('state', 80).nullable(),
    nationality: (t) => t.string('nationality', 80).nullable(),
    id_document_type: (t) => t.string('id_document_type', 30).nullable(),
    id_document_key: (t) => t.string('id_document_key', 255).nullable(),
    id_document_content_type: (t) => t.string('id_document_content_type', 40).nullable(),
    id_document_uploaded_at: (t) => t.datetime('id_document_uploaded_at', { precision: 3 }).nullable(),
  };
  for (const [name, add] of Object.entries(guestCols)) {
    if (!(await knex.schema.hasColumn('guests', name))) await knex.schema.alterTable('guests', add);
  }

  if (!(await knex.schema.hasColumn('room_types', 'discount_percent'))) {
    await knex.schema.alterTable('room_types', (t) => {
      t.decimal('discount_percent', 5, 2).notNullable().defaultTo(0);
    });
  }
}

export async function down(knex) {
  for (const name of ['state', 'nationality', 'id_document_type', 'id_document_key', 'id_document_content_type', 'id_document_uploaded_at']) {
    if (await knex.schema.hasColumn('guests', name)) await knex.schema.alterTable('guests', (t) => t.dropColumn(name));
  }
  if (await knex.schema.hasColumn('room_types', 'discount_percent')) {
    await knex.schema.alterTable('room_types', (t) => t.dropColumn('discount_percent'));
  }
}
