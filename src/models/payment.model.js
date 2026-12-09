import { db, json } from '../config/db.js';

/** Table: payment_transactions (online payments, currently Paystack). */

const parse = (row) => {
  if (!row) return row;
  const safe = (v) => {
    if (v == null) return null;
    try {
      return JSON.parse(v);
    } catch {
      return null;
    }
  };
  return { ...row, booking: safe(row.booking), result: safe(row.result) };
};

export async function create(fields, trx = db) {
  const [id] = await trx('payment_transactions').insert({
    ...fields,
    booking: json(fields.booking),
    result: json(fields.result),
  });
  return id;
}

export async function findByReference(reference, trx = db) {
  return parse(await trx('payment_transactions').where({ reference }).first());
}

/** Row lock so the verify call and the webhook can't fulfil the same payment twice. */
export async function lockByReference(reference, trx) {
  return parse(await trx('payment_transactions').where({ reference }).forUpdate().first());
}

export function update(id, fields, trx = db) {
  const patch = { ...fields };
  if ('booking' in patch) patch.booking = json(patch.booking);
  if ('result' in patch) patch.result = json(patch.result);
  return trx('payment_transactions').where({ id }).update(patch);
}

/** Marks the one-time guest session as handed out; returns true only for the first caller. */
export async function claimSession(id, trx = db) {
  const n = await trx('payment_transactions').where({ id }).whereNull('session_claimed_at').update({ session_claimed_at: new Date() });
  return n > 0;
}
