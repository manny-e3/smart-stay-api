import { db } from '../config/db.js';
import * as Device from '../models/device.model.js';
import { bus, EVENTS } from '../realtime/eventBus.js';
import { raiseAlert } from './alerts.service.js';
import { badRequest, notFound } from '../utils/errors.js';

const HEARTBEAT_TIMEOUT_MS = 90 * 1000;

function parseJson(val, fallback = {}) {
  if (!val) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
}

export async function getOrCreateDustbinAdapter(trx = db) {
  let adapter = await trx('adapters').where({ vendor: 'dustbin' }).first();
  if (!adapter) {
    const [id] = await trx('adapters').insert({
      name: 'Central Smart Dustbins',
      vendor: 'dustbin',
      config: JSON.stringify({ protocol: 'mqtt' }),
      is_enabled: true,
      status: 'healthy',
    });
    adapter = await trx('adapters').where({ id }).first();
  }
  return adapter;
}

export function toDustbinDto(row) {
  const caps = parseJson(row.capabilities, {});
  const state = parseJson(row.state, {});
  const lastSeenAt = row.last_seen_at ? new Date(row.last_seen_at) : null;
  const hubOnline = Boolean(
    row.online &&
    lastSeenAt &&
    Date.now() - lastSeenAt.getTime() <= HEARTBEAT_TIMEOUT_MS
  );
  const sensorOnline = Boolean(hubOnline && state.sensorOnline !== false && state.fillPercentage != null);
  const fillPercentage = sensorOnline ? Number(state.fillPercentage) : null;
  const distanceCm = sensorOnline && state.distanceCm != null ? Number(state.distanceCm) : null;
  const wasteLevelCm = sensorOnline && state.wasteLevelCm != null ? Number(state.wasteLevelCm) : null;

  let status = 'OFFLINE';
  if (hubOnline && !sensorOnline) {
    status = 'SENSOR_ERROR';
  } else if (sensorOnline) {
    status = fillPercentage >= 95 ? 'FULL' : fillPercentage >= 75 ? 'ALMOST_FULL' : 'NORMAL';
  }

  return {
    id: row.id,
    deviceId: row.external_id,
    name: row.name || 'Central Smart Dustbin',
    location: caps.location || 'Main Facility',
    binHeightCm: Number(state.binHeightCm ?? caps.binHeightCm ?? 300),
    fullDistanceCm: Number(state.fullDistanceCm ?? caps.fullDistanceCm ?? 30),
    online: hubOnline,
    sensorOnline,
    distanceCm,
    wasteLevelCm,
    fillPercentage,
    status,
    temperature: hubOnline && state.temperature != null ? Number(state.temperature) : null,
    humidity: hubOnline && state.humidity != null ? Number(state.humidity) : null,
    pressure: hubOnline && state.pressure != null ? Number(state.pressure) : null,
    gasResistance: hubOnline && state.gasResistance != null ? Number(state.gasResistance) : null,
    airQuality: hubOnline ? (state.airQuality || null) : null,
    batteryVoltage: hubOnline && state.batteryVoltage != null ? Number(state.batteryVoltage) : null,
    batteryPercentage: hubOnline && state.batteryPercentage != null ? Number(state.batteryPercentage) : null,
    batteryHealth: hubOnline ? (state.batteryHealth || null) : null,
    emptiedAt: state.emptiedAt || null,
    lastSeenAt: lastSeenAt ? lastSeenAt.toISOString() : null,
  };
}

async function loadDustbinById(id) {
  const adapter = await getOrCreateDustbinAdapter();
  const row = await db('devices as d')
    .leftJoin('device_states as ds', 'ds.device_id', 'd.id')
    .where('d.id', id)
    .where('d.adapter_id', adapter.id)
    .first(
      'd.id',
      'd.external_id',
      'd.name',
      'd.capabilities',
      'ds.online',
      'ds.state',
      'ds.last_seen_at'
    );
  return row || null;
}

export async function listDustbins(hotelId = null) {
  const adapter = await getOrCreateDustbinAdapter();
  const q = db('devices as d')
    .leftJoin('device_states as ds', 'ds.device_id', 'd.id')
    .where('d.adapter_id', adapter.id)
    .where('d.is_active', true);
  if (hotelId != null) q.where('d.hotel_id', hotelId);
  const rows = await q
    .orderBy('d.id', 'asc')
    .select(
      'd.id',
      'd.external_id',
      'd.name',
      'd.capabilities',
      'ds.online',
      'ds.state',
      'ds.last_seen_at'
    );
  return rows.map(toDustbinDto);
}

export async function registerDustbin({ deviceId, name, location, binHeightCm = 300, fullDistanceCm = 30 }, hotelId = 1) {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) throw badRequest('deviceId is required');

  const adapter = await getOrCreateDustbinAdapter();
  let dev = await db('devices').where({ adapter_id: adapter.id, external_id: cleanId }).first();
  const caps = {
    location: location || 'Main Facility',
    binHeightCm: Number(binHeightCm) || 300,
    fullDistanceCm: Number(fullDistanceCm) || 30,
  };

  if (!dev) {
    const [id] = await db('devices').insert({
      hotel_id: hotelId ?? 1,
      adapter_id: adapter.id,
      external_id: cleanId,
      room_id: null,
      type: 'sensor',
      name: name || 'Central Smart Dustbin',
      capabilities: JSON.stringify(caps),
      is_active: true,
    });
    await db('device_states').insert({
      device_id: id,
      online: false,
      state: JSON.stringify({}),
      last_seen_at: null,
    }).onConflict('device_id').ignore();
    dev = { id };
  } else {
    const existingCaps = parseJson(dev.capabilities, {});
    await db('devices').where({ id: dev.id }).update({
      name: name || dev.name,
      capabilities: JSON.stringify({ ...existingCaps, ...caps }),
      is_active: true,
    });
  }

  const dto = toDustbinDto(await loadDustbinById(dev.id));
  bus.publish(EVENTS.DUSTBIN_UPDATED, dto);
  return dto;
}

export async function updateDustbin(id, { name, location, binHeightCm, fullDistanceCm }) {
  const row = await loadDustbinById(id);
  if (!row) throw notFound(`Dustbin ${id}`);

  const caps = parseJson(row.capabilities, {});
  const nextCaps = {
    ...caps,
    ...(location !== undefined ? { location } : {}),
    ...(binHeightCm !== undefined ? { binHeightCm: Number(binHeightCm) } : {}),
    ...(fullDistanceCm !== undefined ? { fullDistanceCm: Number(fullDistanceCm) } : {}),
  };

  await db('devices').where({ id: row.id }).update({
    ...(name !== undefined ? { name } : {}),
    capabilities: JSON.stringify(nextCaps),
  });

  const dto = toDustbinDto(await loadDustbinById(row.id));
  bus.publish(EVENTS.DUSTBIN_UPDATED, dto);
  return dto;
}

export async function markDustbinEmptied(id) {
  const row = await loadDustbinById(id);
  if (!row) throw notFound(`Dustbin ${id}`);

  const prevState = parseJson(row.state, {});
  const now = new Date();
  const nextState = {
    ...prevState,
    emptiedAt: now.toISOString(),
  };

  await Device.updateState(row.id, { state: nextState });

  // Resolve any open alert for this central dustbin
  await db('alerts')
    .where({ device_id: row.id, status: 'open' })
    .update({
      status: 'resolved',
      resolved_at: now,
      resolution_note: 'Dustbin marked emptied by staff',
    });

  const dto = toDustbinDto(await loadDustbinById(row.id));
  bus.publish(EVENTS.DUSTBIN_UPDATED, dto);
  return dto;
}

export async function deleteDustbin(id) {
  const row = await loadDustbinById(id);
  if (!row) throw notFound(`Dustbin ${id}`);
  await db('devices').where({ id: row.id }).delete();
  return { ok: true, id: Number(id) };
}

export async function acceptDustbinTelemetry(payload) {
  const deviceId = String(payload?.deviceId || '').trim();
  if (!deviceId) throw badRequest('deviceId is required');

  const adapter = await getOrCreateDustbinAdapter();
  let dev = await db('devices').where({ adapter_id: adapter.id, external_id: deviceId }).first();

  if (!dev) {
    const [id] = await db('devices').insert({
      adapter_id: adapter.id,
      external_id: deviceId,
      room_id: null,
      type: 'sensor',
      name: payload.name || `Central Dustbin (${deviceId})`,
      capabilities: JSON.stringify({
        location: payload.location || 'Main Facility',
        binHeightCm: Number(payload.binHeightCm ?? 300),
        fullDistanceCm: Number(payload.fullDistanceCm ?? 30),
      }),
      is_active: true,
    });
    await db('device_states').insert({
      device_id: id,
      online: true,
      state: JSON.stringify({}),
      last_seen_at: new Date(),
    }).onConflict('device_id').ignore();
    dev = await db('devices').where({ id }).first();
  }

  const prevRow = await loadDustbinById(dev.id);
  const prevState = parseJson(prevRow?.state, {});
  const now = new Date();

  const fillPercentage = payload.fillPercentage != null ? Number(payload.fillPercentage) : null;
  const distanceCm = payload.distanceCm != null ? Number(payload.distanceCm) : null;
  const wasteLevelCm = payload.wasteLevelCm != null ? Number(payload.wasteLevelCm) : null;
  const sensorOnline = payload.online !== false && fillPercentage != null;
  const batteryVoltage = payload.batteryVoltage != null ? Number(payload.batteryVoltage) : null;
  const batteryPercentage = payload.batteryPercentage != null ? Number(payload.batteryPercentage) : null;
  const batteryHealth = payload.batteryHealth || (
    batteryVoltage != null ? (batteryVoltage >= 3.7 ? 'Good' : batteryVoltage >= 3.4 ? 'Fair' : 'Low') : null
  );

  const state = {
    ...prevState,
    sensorOnline,
    distanceCm: sensorOnline ? distanceCm : null,
    wasteLevelCm: sensorOnline ? wasteLevelCm : null,
    fillPercentage: sensorOnline ? fillPercentage : null,
    temperature: payload.temperature != null ? Number(payload.temperature) : null,
    humidity: payload.humidity != null ? Number(payload.humidity) : null,
    pressure: payload.pressure != null ? Number(payload.pressure) : null,
    gasResistance: payload.gasResistance != null ? Number(payload.gasResistance) : null,
    airQuality: payload.airQuality || null,
    batteryVoltage,
    batteryPercentage,
    batteryHealth,
    binHeightCm: Number(payload.binHeightCm ?? prevState.binHeightCm ?? 300),
    fullDistanceCm: Number(payload.fullDistanceCm ?? prevState.fullDistanceCm ?? 30),
    status: sensorOnline
      ? (fillPercentage >= 95 ? 'FULL' : fillPercentage >= 75 ? 'ALMOST_FULL' : 'NORMAL')
      : 'SENSOR_ERROR',
  };

  await Device.updateState(dev.id, { online: true, state, last_seen_at: now });

  if (batteryVoltage != null && batteryVoltage > 0.5 && batteryVoltage < 3.3) {
    const caps = parseJson(dev.capabilities, {});
    await raiseAlert({
      type: 'low_battery',
      severity: 'warning',
      source: 'device',
      title: `Low Battery on Central Dustbin (${caps.location || dev.name})`,
      message: `${dev.name} (${deviceId}) battery is low (${batteryVoltage.toFixed(2)}V).`,
      roomId: null,
      deviceId: dev.id,
      adapterId: adapter.id,
    });
  }

  if (sensorOnline && fillPercentage >= 75) {
    const caps = parseJson(dev.capabilities, {});
    const isCritical = fillPercentage >= 95 || (distanceCm != null && distanceCm <= state.fullDistanceCm);
    await raiseAlert({
      type: 'device_fault',
      severity: isCritical ? 'critical' : 'warning',
      source: 'device',
      title: `Central Dustbin ${isCritical ? 'Full' : 'Almost Full'} (${caps.location || dev.name})`,
      message: `${dev.name} (${deviceId}) reached ${fillPercentage.toFixed(1)}% capacity (${distanceCm ?? '--'} cm clearance).`,
      roomId: null,
      deviceId: dev.id,
      adapterId: adapter.id,
    });
  }

  const dto = toDustbinDto(await loadDustbinById(dev.id));
  bus.publish(EVENTS.DUSTBIN_UPDATED, dto);
  return dto;
}

