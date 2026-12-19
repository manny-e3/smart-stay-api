import { db, json } from '../config/db.js';

/** Table: settings (one row per setting: key, JSON value). */

export function findAll(hotelId = 1) {
  return db('settings').where({ hotel_id: hotelId }).select('key', 'value');
}

/** Inserts or replaces one setting. */
export function upsert(key, value, updatedBy, trx = db, hotelId = 1) {
  return trx('settings')
    .insert({ hotel_id: hotelId, key, value: json(value), updated_by: updatedBy ?? null })
    .onConflict(['hotel_id', 'key'])
    .merge(['value', 'updated_by']);
}

/** Inserts a setting only if it doesn't exist yet (used by seeds). */
export function insertIfMissing(key, value, trx = db, hotelId = 1) {
  return trx('settings').insert({ hotel_id: hotelId, key, value: json(value) }).onConflict(['hotel_id', 'key']).ignore();
}
