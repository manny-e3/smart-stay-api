/**
 * Migration: request_items — store inventory items a guest asked for in a service request.
 * Stock is deducted (inventory_transactions type guest_issue) when staff mark the request done.
 */

export async function up(knex) {
  await knex.schema.createTable('request_items', (t) => {
    t.increments('id');
    t.integer('request_id').unsigned().notNullable().references('requests.id').onDelete('CASCADE');
    t.integer('item_id').unsigned().notNullable().references('inventory_items.id').onDelete('CASCADE');
    t.integer('quantity').unsigned().notNullable();
    t.datetime('issued_at', { precision: 3 }).nullable();
    t.index(['request_id']);
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('request_items');
}
