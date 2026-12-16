/**
 * Migration: public uploads (room and menu photos) stored in the database.
 * Hosts such as Render wipe the server's disk on every deploy or restart, so files saved under
 * /uploads disappeared. They now live here and are still served at /uploads/<filename>.
 */
export async function up(knex) {
  await knex.schema.createTable('uploaded_files', (t) => {
    t.string('filename', 120).primary();
    t.string('content_type', 60).notNullable();
    t.integer('size_bytes').unsigned().notNullable();
    t.specificType('data', 'LONGBLOB').notNullable();
    t.datetime('created_at', { precision: 3 }).notNullable().defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('uploaded_files');
}
