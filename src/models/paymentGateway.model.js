import { db } from '../config/db.js';

/** Table: payment_gateways (one row per provider). Secret columns hold encrypted text. */

export function findAll() {
  return db('payment_gateways').select('*');
}

export function find(provider) {
  return db('payment_gateways').where({ provider }).first();
}

/** Inserts or updates one provider's row with the given columns. */
export function upsert(provider, fields, trx = db) {
  return trx('payment_gateways')
    .insert({ provider, ...fields })
    .onConflict('provider')
    .merge(fields);
}
