/**
 * Migration: add department-specific roles to staff.role ENUM:
 *   - storekeeper: Store department (inventory & procurement management)
 *   - accountant:  Accounts department (daily transactions, folios, payments, reports)
 *   - auditor:     Audit department (read-only access to all daily transactions & audit trail)
 */

const NEW_ROLES = "'service','maintenance','front_desk','manager','admin','super_admin','storekeeper','accountant','auditor'";
const OLD_ROLES = "'service','maintenance','front_desk','manager','admin','super_admin'";

export async function up(knex) {
  await knex.raw(`ALTER TABLE \`staff\` MODIFY COLUMN \`role\` ENUM(${NEW_ROLES}) NOT NULL`);
}

export async function down(knex) {
  await knex('staff').whereIn('role', ['storekeeper', 'accountant', 'auditor']).update({ role: 'service' });
  await knex.raw(`ALTER TABLE \`staff\` MODIFY COLUMN \`role\` ENUM(${OLD_ROLES}) NOT NULL`);
}
