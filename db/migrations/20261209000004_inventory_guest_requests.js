/**
 * Migration: store inventory management + groundwork for guest item requests.
 *  - inventory_items.is_active          soft deactivate / reactivate items
 *  - inventory_items.guest_requestable  guests may request this item in the app
 *  - inventory_items.guest_max_qty      most a guest may request at once
 *  - inventory_transactions.type        adds 'guest_issue' (staff delivering a guest's item request)
 */

const OLD_TYPES = ['purchase_intake', 'room_refill', 'minibar_refill', 'wastage', 'adjustment'];
const NEW_TYPES = [...OLD_TYPES, 'guest_issue'];
const enumSql = (values) => values.map((v) => `'${v}'`).join(', ');

export async function up(knex) {
  await knex.schema.alterTable('inventory_items', (t) => {
    t.boolean('is_active').notNullable().defaultTo(true);
    t.boolean('guest_requestable').notNullable().defaultTo(false);
    t.integer('guest_max_qty').notNullable().defaultTo(5);
    t.index(['is_active', 'guest_requestable'], 'inventory_items_guest_idx');
  });

  await knex.raw(`ALTER TABLE inventory_transactions MODIFY COLUMN type ENUM(${enumSql(NEW_TYPES)}) NOT NULL`);
  await knex.schema.alterTable('inventory_transactions', (t) => {
    t.index(['item_id', 'created_at'], 'inventory_transactions_item_created_idx');
  });
}

export async function down(knex) {
  // MySQL let the composite index stand in for the item_id foreign key's own index, so add one back first.
  await knex.schema.alterTable('inventory_transactions', (t) => {
    t.index(['item_id'], 'inventory_transactions_item_id_index');
  });
  await knex.schema.alterTable('inventory_transactions', (t) => {
    t.dropIndex(['item_id', 'created_at'], 'inventory_transactions_item_created_idx');
  });
  await knex('inventory_transactions').where({ type: 'guest_issue' }).update({ type: 'adjustment' });
  await knex.raw(`ALTER TABLE inventory_transactions MODIFY COLUMN type ENUM(${enumSql(OLD_TYPES)}) NOT NULL`);

  await knex.schema.alterTable('inventory_items', (t) => {
    t.dropIndex(['is_active', 'guest_requestable'], 'inventory_items_guest_idx');
    t.dropColumn('is_active');
    t.dropColumn('guest_requestable');
    t.dropColumn('guest_max_qty');
  });
}
