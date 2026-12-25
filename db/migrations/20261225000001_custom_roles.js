/**
 * Migration: convert staff.role from fixed ENUM to VARCHAR(60) so hotels can
 * create, edit, and assign custom department roles from Roles Management.
 */

export async function up(knex) {
  await knex.raw("ALTER TABLE `staff` MODIFY COLUMN `role` VARCHAR(60) NOT NULL");
}

export async function down(knex) {
  const BUILTIN = ['service', 'maintenance', 'front_desk', 'manager', 'admin', 'super_admin', 'storekeeper', 'accountant', 'auditor'];
  await knex('staff').whereNotIn('role', BUILTIN).update({ role: 'service' });
  await knex.raw(
    "ALTER TABLE `staff` MODIFY COLUMN `role` ENUM('service','maintenance','front_desk','manager','admin','super_admin','storekeeper','accountant','auditor') NOT NULL",
  );
}
