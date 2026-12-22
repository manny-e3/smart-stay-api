import bcrypt from 'bcryptjs';
import { env } from '../../src/config/env.js';
import { DEFAULT_SETTINGS } from '../../src/services/settings.service.js';

/** Creates the first hotel admin, platform super_admin, and default settings. Safe to run again. */
export async function seed(knex) {
  const existing = await knex('staff').where({ email: env.admin.email.toLowerCase() }).first('id');
  if (!existing) {
    await knex('staff').insert({
      hotel_id: 1,
      name: env.admin.name,
      email: env.admin.email.toLowerCase(),
      role: 'admin',
      password_hash: await bcrypt.hash(env.admin.password, 12),
    });
    console.log(`Created admin ${env.admin.email}. Change the password after first login.`);
  }

  const superEmail = (process.env.SUPER_ADMIN_EMAIL || 'aboajahemmanuel@gmail.com').toLowerCase();
  const superPassword = process.env.SUPER_ADMIN_PASSWORD || 'password';
  const existingSuper = await knex('staff').where({ role: 'super_admin' }).first('id');
  if (!existingSuper) {
    await knex('staff').insert({
      hotel_id: null,
      name: 'Platform Super Admin',
      email: superEmail,
      role: 'super_admin',
      password_hash: await bcrypt.hash(superPassword, 12),
    });
    console.log(`Created platform super_admin: ${superEmail} (change password after first login).`);
  }
  //test
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await knex('settings').insert({ hotel_id: 1, key, value: JSON.stringify(value) }).onConflict(['hotel_id', 'key']).ignore();
  }
}
