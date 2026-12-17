import { db } from '../config/db.js';

/** Table: energy_readings (kWh per room and meter per hour). */

const INTERVAL_FORMATS = { hour: '%Y-%m-%d %H:00', day: '%Y-%m-%d', month: '%Y-%m' };

/**
 * Sources that are not real measurements, left out of every chart and total:
 *   seed        demo data from db/seeds
 *   esp32_pzem  old ESP32 rows that stored the meter's lifetime counter instead of the hour's use
 * Readings from meters on the mock (simulator) adapter are left out too.
 */
export const NOT_MEASURED_SOURCES = ['seed', 'esp32_pzem'];

function readings({ from, to, floor, roomId }) {
  const q = db('energy_readings as e')
    .join('rooms as r', 'r.id', 'e.room_id')
    .join('floors as f', 'f.id', 'r.floor_id')
    .where('e.period_start', '>=', from)
    .where('e.period_start', '<', to)
    .whereNotIn('e.source', NOT_MEASURED_SOURCES)
    .whereNotExists(function mockMeters() {
      this.select(db.raw('1'))
        .from('devices as md')
        .join('adapters as ma', 'ma.id', 'md.adapter_id')
        .whereRaw('md.id = e.device_id')
        .where('ma.vendor', 'mock');
    });
  if (floor?.length) q.whereIn('f.number', floor);
  if (roomId) q.where('e.room_id', roomId);
  return q;
}

/** kWh per room (or floor) per hour/day/month: rows of { key_id, label, floor?, period, kwh }. */
export function series(filters, groupBy, interval) {
  const keyCols = groupBy === 'floor' ? ['f.id as key_id', 'f.number as label'] : ['r.id as key_id', 'r.number as label', 'f.number as floor'];
  const groupCols = groupBy === 'floor' ? ['f.id', 'f.number'] : ['r.id', 'r.number', 'f.number'];
  return readings(filters)
    .select(keyCols)
    .select(db.raw('DATE_FORMAT(e.period_start, ?) AS period', [INTERVAL_FORMATS[interval]]))
    .sum({ kwh: 'e.kwh' })
    .groupBy([...groupCols, 'period'])
    .orderBy('period');
}

/** The 10 rooms that used the most energy. */
export function top10Rooms(filters) {
  return readings(filters).select('r.id as room_id', 'r.number', 'f.number as floor').sum({ kwh: 'e.kwh' }).groupBy('r.id', 'r.number', 'f.number').orderBy('kwh', 'desc').limit(10);
}

export async function totalKwh(filters) {
  const row = await readings(filters).sum({ kwh: 'e.kwh' }).first();
  return row?.kwh ?? 0;
}

/** Number of rooms with at least one reading in the range. */
export async function roomsReporting(filters) {
  const row = await readings(filters).countDistinct({ n: 'e.room_id' }).first();
  return Number(row?.n ?? 0);
}

/** Real (non-simulated) power meters with their room and current state. */
export function liveMeters({ floor, roomId } = {}) {
  const q = db('devices as d')
    .join('adapters as a', 'a.id', 'd.adapter_id')
    .leftJoin('device_states as s', 's.device_id', 'd.id')
    .leftJoin('rooms as r', 'r.id', 'd.room_id')
    .leftJoin('floors as f', 'f.id', 'r.floor_id')
    .where('d.type', 'meter')
    .where('d.is_active', true)
    .whereNot('a.vendor', 'mock')
    .select('d.id', 'd.room_id', 's.online', 's.state', 's.last_seen_at');
  if (floor?.length) q.whereIn('f.number', floor);
  if (roomId) q.where('d.room_id', roomId);
  return q;
}

/** Rows for the CSV export: { period, floor, room, kwh }. */
export function exportRows(filters, interval) {
  return readings(filters)
    .select('r.number as room', 'f.number as floor')
    .select(db.raw('DATE_FORMAT(e.period_start, ?) AS period', [INTERVAL_FORMATS[interval]]))
    .sum({ kwh: 'e.kwh' })
    .groupBy('r.number', 'f.number', 'period')
    .orderBy(['period', 'f.number', 'r.number']);
}

/** Inserts readings, replacing any existing value for the same room, device and hour. */
export function upsertMany(rows) {
  return db('energy_readings').insert(rows).onConflict(['room_id', 'device_id', 'period_start']).merge(['kwh', 'source']);
}

/** Start of the newest reading for these meters. */
export async function latestReadingAt(deviceIds) {
  const row = await db('energy_readings').whereIn('device_id', deviceIds).max({ at: 'period_start' }).first();
  return row?.at ?? null;
}
