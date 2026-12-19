import { db } from '../config/db.js';

/** Table: payment_gateways (one row per provider). Secret columns hold encrypted text. */

export function findAll(hotelId = 1) {
  return db('payment_gateways').where({ hotel_id: hotelId }).select('*');
}

export function find(provider, hotelId = 1) {
  return db('payment_gateways').where({ hotel_id: hotelId, provider }).first();
}

/** Inserts or updates one provider's row with the given columns. */
export function upsert(provider, fields, trx = db, hotelId = 1) {
  return trx('payment_gateways')
    .insert({ hotel_id: hotelId, provider, ...fields })
    .onConflict(['hotel_id', 'provider'])
    .merge(fields);
}
