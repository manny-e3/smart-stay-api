/**
 * Migration: in-room dining (room service).
 *  - pos_categories.section      'food' or 'drinks', so guests see a Food / Drinks menu
 *  - pos_orders.status           adds 'on_the_way' (between preparing and served)
 *  - pos_orders.source           'staff' (POS terminal) or 'guest' (ordered in the app)
 *  - pos_orders.delivery_time    what the guest asked for, e.g. "As soon as possible"
 *  - pos_orders.printed_at       when the kitchen ticket was first printed
 *  - Makes sure the room service outlet (code OUT-IRD) exists.
 */

const OLD_STATUSES = ['draft', 'sent_to_kitchen', 'preparing', 'served', 'completed', 'voided'];
const NEW_STATUSES = ['draft', 'sent_to_kitchen', 'preparing', 'on_the_way', 'served', 'completed', 'voided'];
const enumSql = (values) => values.map((v) => `'${v}'`).join(', ');

const ROOM_SERVICE_OUTLET = 'OUT-IRD';

export async function up(knex) {
  await knex.schema.alterTable('pos_categories', (t) => {
    t.enu('section', ['food', 'drinks']).notNullable().defaultTo('food');
  });
  await knex('pos_categories')
    .where((q) => {
      for (const word of ['drink', 'cocktail', 'beverage', 'wine', 'juice', 'beer', 'spirit', 'coffee', 'smoothie']) q.orWhere('name', 'like', `%${word}%`);
    })
    .update({ section: 'drinks' });

  await knex.raw(`ALTER TABLE pos_orders MODIFY COLUMN status ENUM(${enumSql(NEW_STATUSES)}) NOT NULL DEFAULT 'draft'`);
  await knex.schema.alterTable('pos_orders', (t) => {
    t.string('source', 20).notNullable().defaultTo('staff');
    t.string('delivery_time', 60).nullable();
    t.datetime('printed_at', { precision: 3 }).nullable();
    t.index(['outlet_id', 'status', 'created_at'], 'pos_orders_outlet_status_idx');
  });

  const outlet = await knex('pos_outlets').where({ code: ROOM_SERVICE_OUTLET }).first('id');
  if (!outlet) {
    await knex('pos_outlets').insert({ name: 'In-Room Dining Kitchen', code: ROOM_SERVICE_OUTLET, is_active: true, opening_hours: '24 hours' });
  }
}

export async function down(knex) {
  await knex.schema.alterTable('pos_orders', (t) => {
    t.dropIndex(['outlet_id', 'status', 'created_at'], 'pos_orders_outlet_status_idx');
  });
  await knex.schema.alterTable('pos_orders', (t) => {
    t.dropColumn('source');
    t.dropColumn('delivery_time');
    t.dropColumn('printed_at');
  });
  await knex('pos_orders').where({ status: 'on_the_way' }).update({ status: 'preparing' });
  await knex.raw(`ALTER TABLE pos_orders MODIFY COLUMN status ENUM(${enumSql(OLD_STATUSES)}) NOT NULL DEFAULT 'draft'`);
  await knex.schema.alterTable('pos_categories', (t) => {
    t.dropColumn('section');
  });
}
