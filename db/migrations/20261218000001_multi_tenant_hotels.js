/**
 * Multi-tenant hotels foundation:
 *  - `hotels` table for onboarded properties
 *  - `super_admin` role on `staff` (with nullable `hotel_id`)
 *  - `hotel_id` scoping on tenant-owned tables (backfilled to default hotel id=1)
 */

const ts = (knex, t, name, { nullable = false, defaultNow = true } = {}) => {
  const col = t.datetime(name, { precision: 3 });
  if (nullable) col.nullable();
  else col.notNullable();
  if (defaultNow) col.defaultTo(knex.raw('CURRENT_TIMESTAMP(3)'));
  return col;
};

const TENANT_TABLES = [
  'floors',
  'room_types',
  'rooms',
  'adapters',
  'devices',
  'guests',
  'stays',
  'requests',
  'alerts',
  'feedback',
  'rules',
  'pms_connections',
  'payment_transactions',
  'pos_outlets',
  'pos_categories',
  'pos_menu_items',
  'pos_orders',
  'inventory_categories',
  'inventory_items',
  'vendors',
  'purchase_orders',
  'folios',
];

async function hasIndex(knex, table, indexName) {
  const [rows] = await knex.raw('SHOW INDEX FROM ?? WHERE Key_name = ?', [table, indexName]);
  return rows.length > 0;
}

export async function up(knex) {
  if (!(await knex.schema.hasTable('hotels'))) {
    await knex.schema.createTable('hotels', (t) => {
      t.increments('id');
      t.string('name', 160).notNullable();
      t.string('slug', 80).notNullable().unique();
      t.string('code', 24).notNullable().unique();
      t.enu('status', ['active', 'suspended']).notNullable().defaultTo('active');
      t.string('plan', 40).notNullable().defaultTo('standard');
      t.string('contact_email', 190).nullable();
      t.string('contact_phone', 40).nullable();
      t.string('address', 255).nullable();
      ts(knex, t, 'created_at');
      ts(knex, t, 'updated_at').defaultTo(knex.raw('CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'));
      t.index(['status']);
    });
  }

  // Backfill default hotel (id = 1) so all existing records belong to it
  const existingHotel = await knex('hotels').where({ id: 1 }).first();
  if (!existingHotel) {
    await knex('hotels').insert({
      id: 1,
      name: 'SmartStay Flagship',
      slug: 'smartstay-flagship',
      code: 'SMARTSTAY',
      status: 'active',
      plan: 'enterprise',
    });
  }

  // Staff: add super_admin to role enum and nullable hotel_id (NULL for platform super_admin)
  await knex.raw(
    "ALTER TABLE `staff` MODIFY COLUMN `role` ENUM('service','maintenance','front_desk','manager','admin','super_admin') NOT NULL"
  );
  if (!(await knex.schema.hasColumn('staff', 'hotel_id'))) {
    await knex.schema.alterTable('staff', (t) => {
      t.integer('hotel_id').unsigned().nullable().references('hotels.id').onDelete('SET NULL');
      t.index(['hotel_id', 'role', 'is_active']);
    });
    await knex('staff').whereNot({ role: 'super_admin' }).update({ hotel_id: 1 });
  }

  // Audit log: nullable hotel_id (NULL for platform-level events)
  if (!(await knex.schema.hasColumn('audit_log', 'hotel_id'))) {
    await knex.schema.alterTable('audit_log', (t) => {
      t.integer('hotel_id').unsigned().nullable().references('hotels.id').onDelete('SET NULL');
      t.index(['hotel_id', 'created_at']);
    });
    await knex('audit_log').update({ hotel_id: 1 });
  }

  // Add hotel_id (default 1) to all tenant-owned tables
  for (const table of TENANT_TABLES) {
    if ((await knex.schema.hasTable(table)) && !(await knex.schema.hasColumn(table, 'hotel_id'))) {
      await knex.schema.alterTable(table, (t) => {
        t.integer('hotel_id').unsigned().notNullable().defaultTo(1).references('hotels.id').onDelete('CASCADE');
        t.index(['hotel_id']);
      });
    }
  }

  // Scope per-hotel unique constraints (drop single-column uniques, add composite with hotel_id)
  if (await hasIndex(knex, 'floors', 'floors_number_unique')) {
    await knex.schema.alterTable('floors', (t) => {
      t.dropUnique(['number']);
      t.unique(['hotel_id', 'number']);
    });
  }
  if (await hasIndex(knex, 'room_types', 'room_types_name_unique')) {
    await knex.schema.alterTable('room_types', (t) => {
      t.dropUnique(['name']);
      t.unique(['hotel_id', 'name']);
    });
  }
  if (await hasIndex(knex, 'rooms', 'rooms_number_unique')) {
    await knex.schema.alterTable('rooms', (t) => {
      t.dropUnique(['number']);
      t.unique(['hotel_id', 'number']);
    });
  }
  if (await hasIndex(knex, 'adapters', 'adapters_name_unique')) {
    await knex.schema.alterTable('adapters', (t) => {
      t.dropUnique(['name']);
      t.unique(['hotel_id', 'name']);
    });
  }

  // Scope settings & payment_gateways primary keys in a single ALTER TABLE (for sql_require_primary_key)
  if (!(await knex.schema.hasColumn('settings', 'hotel_id'))) {
    await knex.raw(
      'ALTER TABLE `settings` ADD COLUMN `hotel_id` INT UNSIGNED NOT NULL DEFAULT 1, DROP PRIMARY KEY, ADD PRIMARY KEY (`hotel_id`, `key`), ADD CONSTRAINT `settings_hotel_id_foreign` FOREIGN KEY (`hotel_id`) REFERENCES `hotels` (`id`) ON DELETE CASCADE'
    );
  }
  if ((await knex.schema.hasTable('payment_gateways')) && !(await knex.schema.hasColumn('payment_gateways', 'hotel_id'))) {
    await knex.raw(
      'ALTER TABLE `payment_gateways` ADD COLUMN `hotel_id` INT UNSIGNED NOT NULL DEFAULT 1, DROP PRIMARY KEY, ADD PRIMARY KEY (`hotel_id`, `provider`), ADD CONSTRAINT `payment_gateways_hotel_id_foreign` FOREIGN KEY (`hotel_id`) REFERENCES `hotels` (`id`) ON DELETE CASCADE'
    );
  }
}

export async function down(knex) {
  if ((await knex.schema.hasTable('payment_gateways')) && (await knex.schema.hasColumn('payment_gateways', 'hotel_id'))) {
    await knex.raw(
      'ALTER TABLE `payment_gateways` DROP FOREIGN KEY `payment_gateways_hotel_id_foreign`, DROP PRIMARY KEY, ADD PRIMARY KEY (`provider`), DROP COLUMN `hotel_id`'
    );
  }
  if (await knex.schema.hasColumn('settings', 'hotel_id')) {
    await knex.raw(
      'ALTER TABLE `settings` DROP FOREIGN KEY `settings_hotel_id_foreign`, DROP PRIMARY KEY, ADD PRIMARY KEY (`key`), DROP COLUMN `hotel_id`'
    );
  }

  if (await hasIndex(knex, 'adapters', 'adapters_hotel_id_name_unique')) {
    await knex.schema.alterTable('adapters', (t) => {
      t.dropUnique(['hotel_id', 'name']);
      t.unique(['name']);
    });
  }
  if (await hasIndex(knex, 'rooms', 'rooms_hotel_id_number_unique')) {
    await knex.schema.alterTable('rooms', (t) => {
      t.dropUnique(['hotel_id', 'number']);
      t.unique(['number']);
    });
  }
  if (await hasIndex(knex, 'room_types', 'room_types_hotel_id_name_unique')) {
    await knex.schema.alterTable('room_types', (t) => {
      t.dropUnique(['hotel_id', 'name']);
      t.unique(['name']);
    });
  }
  if (await hasIndex(knex, 'floors', 'floors_hotel_id_number_unique')) {
    await knex.schema.alterTable('floors', (t) => {
      t.dropUnique(['hotel_id', 'number']);
      t.unique(['number']);
    });
  }

  for (const table of [...TENANT_TABLES].reverse()) {
    if ((await knex.schema.hasTable(table)) && (await knex.schema.hasColumn(table, 'hotel_id'))) {
      await knex.schema.alterTable(table, (t) => {
        t.dropForeign(['hotel_id']);
        t.dropIndex(['hotel_id']);
        t.dropColumn('hotel_id');
      });
    }
  }

  if (await knex.schema.hasColumn('audit_log', 'hotel_id')) {
    await knex.schema.alterTable('audit_log', (t) => {
      t.dropForeign(['hotel_id']);
      t.dropIndex(['hotel_id', 'created_at']);
      t.dropColumn('hotel_id');
    });
  }

  if (await knex.schema.hasColumn('staff', 'hotel_id')) {
    await knex.schema.alterTable('staff', (t) => {
      t.dropForeign(['hotel_id']);
      t.dropIndex(['hotel_id', 'role', 'is_active']);
      t.dropColumn('hotel_id');
    });
  }
  await knex('staff').where({ role: 'super_admin' }).update({ role: 'admin' });
  await knex.raw(
    "ALTER TABLE `staff` MODIFY COLUMN `role` ENUM('service','maintenance','front_desk','manager','admin') NOT NULL"
  );

  await knex.schema.dropTableIfExists('hotels');
}
