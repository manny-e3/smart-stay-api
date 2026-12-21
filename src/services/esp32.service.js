import * as Room from '../models/room.model.js';
import * as Device from '../models/device.model.js';
import * as Energy from '../models/energy.model.js';
import { db } from '../config/db.js';
import { bus, EVENTS } from '../realtime/eventBus.js';
import { raiseAlert } from './alerts.service.js';
import { notFound } from '../utils/errors.js';
import { canonicalRelay, enqueueCommand, isRelaySettling, popCommands } from '../integrations/devices/esp32.queue.js';

export { enqueueCommand, popCommands };

/**
 * Service to process live telemetry and emergency alerts sent by ESP32 In-Room Hubs.
 */

// Helper to ensure an ESP32 adapter exists
async function getOrCreateEsp32Adapter(trx = db) {
  let adapter = await trx('adapters').where({ vendor: 'esp32' }).first();
  if (!adapter) {
    const [id] = await trx('adapters').insert({
      name: 'ESP32 Smart Room Hubs',
      vendor: 'esp32',
      config: JSON.stringify({ timeoutMgits: 3000 }),
      is_enabled: true,
      status: 'healthy',
    });
    adapter = await trx('adapters').where({ id }).first();
  }
  return adapter;
}

// Helper to find or auto-provision device records for the room
async function ensureRoomDevices(room, adapterId, deviceIp = null, trx = db) {
  const roomNumber = room.number;
  const desired = [
    { external_id: `light-${roomNumber}`, type: 'light', name: 'Suite Light', caps: { dimmable: false } },
    { external_id: `ac-${roomNumber}`, type: 'thermostat', name: 'Air Conditioner', caps: { modes: ['cool', 'heat', 'auto', 'fan'] } },
    { external_id: `tv-${roomNumber}`, type: 'tv', name: 'Smart TV', caps: {} },
    { external_id: `fridge-${roomNumber}`, type: 'other', name: 'Minibar Fridge', caps: {} },
    { external_id: `parlor_light-${roomNumber}`, type: 'light', name: 'Parlor Light', caps: { dimmable: false } },
    { external_id: `parlor_ac-${roomNumber}`, type: 'thermostat', name: 'Parlor Air Conditioner', caps: { modes: ['cool', 'heat', 'auto', 'fan'] } },
    { external_id: `parlor_tv-${roomNumber}`, type: 'tv', name: 'Parlor TV', caps: {} },
    { external_id: `parlor_fridge-${roomNumber}`, type: 'other', name: 'Parlor Fridge', caps: {} },
    { external_id: `light-1-${roomNumber}`, type: 'light', name: 'Ceiling Light', caps: { dimmable: false } },
    { external_id: `light-2-${roomNumber}`, type: 'light', name: 'Bedside Light', caps: { dimmable: false } },
    { external_id: `light-3-${roomNumber}`, type: 'light', name: 'Desk Light', caps: { dimmable: false } },
    { external_id: `light-4-${roomNumber}`, type: 'light', name: 'Bathroom Light', caps: { dimmable: false } },
    { external_id: `meter-pzem-${roomNumber}`, type: 'meter', name: 'AC Power Meter', caps: {} },
    { external_id: `sensor-bme680-${roomNumber}`, type: 'sensor', name: 'Climate & Air Quality Sensor', caps: {} },
    { external_id: `sensor-mq2-${roomNumber}`, type: 'sensor', name: 'Smoke & Gas Sensor', caps: {} },
    { external_id: `sensor-battery-${roomNumber}`, type: 'sensor', name: 'Backup Battery Monitor', caps: {} },
  ];

  // One query for all of them: telemetry arrives every 5 s and the database may be remote.
  const existing = new Map(
    (await trx('devices').where({ adapter_id: adapterId }).whereIn('external_id', desired.map((d) => d.external_id))).map((d) => [d.external_id, d]),
  );
  const devices = [];
  for (const d of desired) {
    let dev = existing.get(d.external_id);
    const initialCaps = JSON.stringify({ ...d.caps, ...(deviceIp ? { ip: deviceIp } : {}) });

    if (!dev) {
      const [id] = await trx('devices').insert({
        adapter_id: adapterId,
        external_id: d.external_id,
        room_id: room.id,
        type: d.type,
        name: d.name,
        capabilities: initialCaps,
        is_active: true,
      });
      await trx('device_states').insert({
        device_id: id,
        online: true,
        state: JSON.stringify({}),
        last_seen_at: new Date(),
      }).onConflict('device_id').ignore();
      dev = await trx('devices').where({ id }).first();
    } else {
      const patch = {};
      if (!dev.is_active) {
        patch.is_active = true;
        dev.is_active = true;
      }
      if (dev.room_id !== room.id) {
        patch.room_id = room.id;
        dev.room_id = room.id;
      }
      if (deviceIp) {
        let existingCaps = dev.capabilities;
        if (typeof existingCaps === 'string') {
          try { existingCaps = JSON.parse(existingCaps); } catch { }
        }
        if (!existingCaps?.ip || existingCaps.ip !== deviceIp) {
          const updated = JSON.stringify({ ...(existingCaps || {}), ip: deviceIp });
          patch.capabilities = updated;
          dev.capabilities = updated;
        }
      }
      if (Object.keys(patch).length > 0) {
        await trx('devices').where({ id: dev.id }).update(patch);
      }
    }
    devices.push(dev);
  }
  return devices;
}

/**
 * The hub's real device code, SMART_<12 hex>, from what staff typed. Staff copy it from different
 * places: the setup page shows "SMART_7CB1C7F9D108", the setup hotspot is
 * "SmartStay_SMART_7CB1C7F9D108", and the router's device list shows the network name
 * "smartstay-7CB1C7F9D108". A hub linked under the network name never got its commands.
 * Anything else (e.g. "SMART_101" for HTTP-firmware hubs) is kept as typed, trimmed.
 */
export function normalizeHubId(input) {
  if (input === null || input === undefined) return input;
  const raw = String(input).trim();
  const core = raw
    .replace(/\.local$/i, '')
    .replace(/^smartstay[-_\s]*/i, '')
    .replace(/^smart[-_\s]*/i, '');
  if (/^[0-9a-f]{12}$/i.test(core)) return `SMART_${core.toUpperCase()}`;
  return raw;
}

/** Every spelling a hub may be stored under, for matching links made before normalizeHubId. */
export function hubIdAliases(deviceId) {
  const id = normalizeHubId(deviceId);
  const m = /^SMART_([0-9A-F]{12})$/.exec(id || '');
  return m ? [id, `smartstay-${m[1]}`, `smartstay-${m[1].toLowerCase()}`] : [id];
}

export async function assignHubToRoom({ roomNumber, deviceId: rawDeviceId, ip = null }) {
  const deviceId = rawDeviceId ? normalizeHubId(rawDeviceId) : rawDeviceId;
  const cleanNum = String(roomNumber).replace(/Room\s*/i, '').trim();
  let room = await Room.findByNumber(cleanNum);
  if (!room && !isNaN(Number(cleanNum))) {
    room = await Room.findById(Number(cleanNum));
  }
  if (!room) {
    room = await Room.findByNumber(roomNumber);
  }
  if (!room) throw notFound(`Room ${roomNumber}`);
  const adapter = await getOrCreateEsp32Adapter();
  await ensureRoomDevices(room, adapter.id, ip);

  // A hub is in one room only: unlink it from any other room first. Otherwise its telemetry
  // and commands would go to whichever room the database happens to return first.
  let unlinkedFrom = [];
  if (deviceId) {
    const aliases = hubIdAliases(deviceId);
    const elsewhere = await db('devices')
      .whereNot('room_id', room.id)
      .whereRaw(
        `JSON_UNQUOTE(JSON_EXTRACT(capabilities, '$.hubDeviceId')) IN (${aliases.map(() => '?').join(',')})`,
        aliases,
      )
      .select('id', 'room_id', 'capabilities');
    for (const d of elsewhere) {
      let caps = d.capabilities;
      if (typeof caps === 'string') {
        try { caps = JSON.parse(caps); } catch { caps = {}; }
      }
      caps = caps || {};
      delete caps.hubDeviceId;
      delete caps.ip;
      await db('devices').where({ id: d.id }).update({ capabilities: JSON.stringify(caps) });
    }
    unlinkedFrom = [...new Set(elsewhere.map((d) => d.room_id))];
  }

  // Update capabilities & online status for ALL devices assigned to this room
  const allDevices = await db('devices').where({ room_id: room.id });
  for (const d of allDevices) {
    let caps = d.capabilities;
    if (typeof caps === 'string') {
      try { caps = JSON.parse(caps); } catch { }
    }
    caps = caps || {};
    if (deviceId) {
      caps.hubDeviceId = deviceId;
      if (ip) caps.ip = ip;
    } else {
      delete caps.hubDeviceId;
      delete caps.ip;
    }
    await db('devices').where({ id: d.id }).update({ capabilities: JSON.stringify(caps) });

    // Device states start OFFLINE until physical hardware actually transmits telemetry
    await db('device_states')
      .where({ device_id: d.id })
      .update({ online: false });
  }

  bus.publish(EVENTS.BOARD_CHANGED, { roomId: room.id, roomNumber: room.number });
  return { ok: true, roomNumber: room.number, deviceId, count: allDevices.length, unlinkedFromRoomIds: unlinkedFrom };
}

/**
 * Telemetry entry point. Answers as soon as the room is known and applies the readings in the
 * background: processing takes several seconds against a remote database, and the hub gives up
 * after 5 s and blocks its command polling meanwhile. While a room's telemetry is being applied,
 * newer reports wait and only the latest is applied next.
 * Commands are never handed out here, only by GET /rooms/:room/commands: a reply the hub has
 * stopped waiting for would lose them.
 */
const telemetryRuns = new Map(); // roomId -> { running: Promise, next: body | null }

export async function acceptTelemetry(body) {
  const room = await resolveHubRoom(body.roomNumber, body.deviceId);
  const run = telemetryRuns.get(room.id);
  if (run) {
    run.next = body;
  } else {
    const entry = { next: null };
    telemetryRuns.set(room.id, entry);
    entry.running = (async () => {
      let current = body;
      while (current) {
        try {
          await applyTelemetry(room, current);
        } catch (err) {
          console.error(`[esp32] telemetry for room ${room.number} failed:`, err.message);
        }
        current = entry.next;
        entry.next = null;
      }
      telemetryRuns.delete(room.id);
    })();
  }
  return { ok: true, roomNumber: room.number, commands: [], processedAt: new Date() };
}

/** Waits until all telemetry received so far has been applied (tests, graceful shutdown). */
export async function telemetryIdle() {
  while (telemetryRuns.size) await Promise.all([...telemetryRuns.values()].map((r) => r.running));
}

/** Applies one telemetry report right away (no queueing). */
export async function processTelemetry(body) {
  const room = await resolveHubRoom(body.roomNumber, body.deviceId);
  return applyTelemetry(room, body);
}

/** The room a hub reports for: by its unique deviceId first (safe across hotels), then room number/id. */
async function resolveHubRoom(roomNumber, deviceId) {
  let room = null;
  if (deviceId) {
    const aliases = hubIdAliases(deviceId); // also finds rooms linked as "smartstay-<hex>"
    const dev = await db('devices')
      .whereRaw(
        `JSON_UNQUOTE(JSON_EXTRACT(capabilities, '$.hubDeviceId')) IN (${aliases.map(() => '?').join(',')})`,
        aliases,
      )
      .orWhere('external_id', 'like', `%${deviceId}%`)
      .first('room_id');
    if (dev?.room_id) {
      room = await Room.findById(dev.room_id);
    }
  }
  const cleanNum = roomNumber ? String(roomNumber).replace(/Room\s*/i, '').trim() : null;
  if (!room && cleanNum) room = await Room.findByNumber(cleanNum);
  if (!room && cleanNum && !isNaN(Number(cleanNum))) {
    room = await Room.findById(Number(cleanNum));
  }
  if (!room && roomNumber) {
    room = await Room.findByNumber(roomNumber);
  }
  if (!room) {
    throw notFound(`Room ${roomNumber || deviceId}`);
  }
  return room;
}

async function applyTelemetry(room, { roomNumber, bme680, pzem, mq2, battery, relays, dustbin, ip }) {
  const adapter = await getOrCreateEsp32Adapter();
  const devices = await ensureRoomDevices(room, adapter.id, ip);
  const byExternal = new Map(devices.map((d) => [d.external_id, d]));

  const now = new Date();
  let bmeIsOnline = false;

  // 1. Update BME680 Sensor / Thermostat State
  if (bme680) {
    const bmeDev = byExternal.get(`sensor-bme680-${room.number}`) || byExternal.get(`sensor-bme680-${roomNumber}`);
    if (bmeDev) {
      const state = {
        temperature: bme680.temperature,
        humidity: bme680.humidity,
        pressure: bme680.pressure,
        gasResistance: bme680.gasResistance,
        airQuality: bme680.airQuality,
      };
      // Firmware sends online:false (and null values) when the BME680 is missing or not answering.
      // Physically impossible readings (e.g. 202 °C, 0 % RH, 1280 hPa from a faulty/fake chip or loose
      // wiring) are treated the same way, so the dashboard shows "--" instead of nonsense.
      const t = Number(bme680.temperature);
      const h = Number(bme680.humidity);
      const p = Number(bme680.pressure);
      const plausible =
        bme680.temperature != null && t > -20 && t < 70 &&
        bme680.humidity != null && h > 1 && h <= 100 &&
        bme680.pressure != null && p > 800 && p < 1100;
      if (!plausible) {
        for (const k of Object.keys(state)) state[k] = null;
      }
      const bmeOnline = bme680.online !== false && plausible;
      bmeIsOnline = bmeOnline;
      await Device.updateState(bmeDev.id, { online: bmeOnline, state, last_seen_at: now });
      bus.publish(EVENTS.DEVICE_STATE, { deviceId: bmeDev.id, roomId: room.id, online: bmeOnline, state });
    }
  }

  // 2. Update PZEM-004T Meter State & Save Energy Reading
  if (pzem) {
    const meterDev = byExternal.get(`meter-pzem-${room.number}`) || byExternal.get(`meter-pzem-${roomNumber}`);
    if (meterDev) {
      const state = {
        voltage: pzem.voltage,
        current: pzem.current,
        power: pzem.power,
        energy: pzem.energy,
        frequency: pzem.frequency,
        pf: pzem.pf,
      };

      // pzem.energy is the meter's lifetime counter (Wh). The hour's use is the counter now minus
      // the counter when the hour started, so remember that starting value in the meter's state.
      const counter = Number(pzem.energy);
      const hasCounter = pzem.online !== false && pzem.energy !== undefined && pzem.energy !== null && Number.isFinite(counter);
      const periodStart = new Date(now);
      periodStart.setUTCMinutes(0, 0, 0);
      let hourUsedKwh = null;
      if (hasCounter) {
        const prevRow = await db('device_states').where({ device_id: meterDev.id }).first('state', 'last_seen_at');
        let prev = prevRow?.state;
        if (typeof prev === 'string') {
          try { prev = JSON.parse(prev); } catch { prev = null; }
        }
        const prevSeen = prevRow?.last_seen_at ? new Date(prevRow.last_seen_at).getTime() : 0;
        const prevCounter = Number(prev?.energy);
        let hourStartWh = Number(prev?.hourStartWh);
        if (prev?.hourPeriod !== periodStart.toISOString() || !Number.isFinite(hourStartWh) || counter < hourStartWh) {
          // New hour (or the meter was reset): start from the last count if it is recent, so the
          // minutes between the last report of the previous hour and now are not lost.
          const recent = now.getTime() - prevSeen < 10 * 60_000;
          hourStartWh = recent && Number.isFinite(prevCounter) && prevCounter <= counter ? prevCounter : counter;
        }
        state.hourPeriod = periodStart.toISOString();
        state.hourStartWh = hourStartWh;
        hourUsedKwh = Number(((counter - hourStartWh) / 1000).toFixed(4));
      }

      await Device.updateState(meterDev.id, { online: Boolean(pzem.online !== false), state, last_seen_at: now });
      bus.publish(EVENTS.DEVICE_STATE, { deviceId: meterDev.id, roomId: room.id, online: pzem.online !== false, state });

      // Record this hour's kWh into energy_readings
      if (hourUsedKwh !== null) {
        try {
          await Energy.upsertMany([
            {
              room_id: room.id,
              device_id: meterDev.id,
              period_start: periodStart,
              kwh: hourUsedKwh,
              source: 'esp32_meter',
            },
          ]);
        } catch (err) {
          console.warn(`[esp32.service] Failed to upsert energy reading: ${err.message}`);
        }
      }
    }
  }

  // 3. Update 4-Channel Relays
  if (relays) {
    const relayMap = [
      { keys: ['light', 'light1'], exts: [`light-${room.number}`, `light-1-${room.number}`] },
      { keys: ['ac', 'light2'], exts: [`ac-${room.number}`, `light-2-${room.number}`] },
      { keys: ['tv', 'light3'], exts: [`tv-${room.number}`, `light-3-${room.number}`] },
      { keys: ['fridge', 'light4'], exts: [`fridge-${room.number}`, `light-4-${room.number}`] },
      { keys: ['parlor_light'], exts: [`parlor_light-${room.number}`] },
      { keys: ['parlor_ac'], exts: [`parlor_ac-${room.number}`] },
      { keys: ['parlor_tv'], exts: [`parlor_tv-${room.number}`] },
      { keys: ['parlor_fridge'], exts: [`parlor_fridge-${room.number}`] },
    ];

    for (const { keys, exts } of relayMap) {
      const val = keys.map((k) => relays[k]).find((v) => v !== undefined);
      if (isRelaySettling(String(room.number), keys[0])) continue; // dashboard command still in flight
      // GPIO 22 is shared with BME680 I2C SCL: when BME680 is online, its pull-up holds GPIO 22 HIGH,
      // so ignore telemetry for parlor_tv and preserve the dashboard-controlled state instead.
      if (keys[0] === 'parlor_tv' && bmeIsOnline) {
        for (const ext of exts) {
          const dev = byExternal.get(ext);
          if (dev) await Device.updateState(dev.id, { online: true, last_seen_at: now });
        }
        continue;
      }
      if (val !== undefined) {
        for (const ext of exts) {
          const dev = byExternal.get(ext);
          if (dev) {
            const state = dev.type === 'thermostat' ? { power: Boolean(val), on: Boolean(val) } : { on: Boolean(val) };
            await Device.updateState(dev.id, { online: true, state, last_seen_at: now });
            bus.publish(EVENTS.DEVICE_STATE, { deviceId: dev.id, roomId: room.id, online: true, state });
          }
        }
      }
    }
  }

  // 4. MQ-2 Safety & Smoke Alert Check
  if (mq2) {
    const mqDev = byExternal.get(`sensor-mq2-${room.number}`) || byExternal.get(`sensor-mq2-${roomNumber}`);
    if (mqDev) {
      const state = { smokeValue: mq2.smokeValue, smokeAlert: Boolean(mq2.smokeAlert) };
      await Device.updateState(mqDev.id, { online: true, state, last_seen_at: now });
    }

    if (mq2.smokeAlert || (mq2.smokeValue && mq2.smokeValue > 2000)) {
      await raiseAlert({
        type: 'device_fault',
        severity: 'critical',
        source: 'device',
        title: `Smoke / Combustible Gas Alarm in Room ${room.number || roomNumber}`,
        message: `MQ-2 sensor detected critical smoke level: ${mq2.smokeValue}. Local siren activated.`,
        roomId: room.id,
        deviceId: mqDev?.id ?? null,
        adapterId: adapter.id,
      });
    }
  }

  // 5. Battery Health Check
  if (battery) {
    const voltage = battery.voltage != null ? Number(battery.voltage) : null;
    const batteryOnline = voltage != null && Number.isFinite(voltage) && voltage > 0.5;
    const percentage = batteryOnline
      ? Math.round(Math.min(100, Math.max(0, ((voltage - 3.0) / (4.2 - 3.0)) * 100)))
      : null;
    const health = batteryOnline
      ? (voltage >= 3.7 ? 'Good' : voltage >= 3.4 ? 'Fair' : 'Low')
      : null;
    const lowBattery = Boolean(batteryOnline && (battery.lowBattery || voltage < 3.3));

    const batDev = byExternal.get(`sensor-battery-${room.number}`) || byExternal.get(`sensor-battery-${roomNumber}`);
    if (batDev) {
      const state = batteryOnline
        ? { voltage, percentage, health, lowBattery }
        : { voltage: null, percentage: null, health: null, lowBattery: false };
      await Device.updateState(batDev.id, { online: batteryOnline, state, last_seen_at: now });
      bus.publish(EVENTS.DEVICE_STATE, { deviceId: batDev.id, roomId: room.id, online: batteryOnline, state });
    }

    if (lowBattery) {
      await raiseAlert({
        type: 'low_battery',
        severity: 'warning',
        source: 'device',
        title: `Low Controller Backup Battery in Room ${room.number || roomNumber}`,
        message: `Mini Smart backup battery voltage is low (${voltage.toFixed(2)}V). Please inspect power supply.`,
        roomId: room.id,
        deviceId: batDev?.id ?? null,
        adapterId: adapter.id,
      });
    }
  }

  // 6. Smart Dustbin Ultrasonic Level
  if (dustbin) {
    const dustbinDev = byExternal.get(`sensor-dustbin-${room.number}`) || byExternal.get(`sensor-dustbin-${roomNumber}`);
    if (dustbinDev) {
      const fillPct = dustbin.fillPercentage != null ? Number(dustbin.fillPercentage) : null;
      const distCm = dustbin.distanceCm != null ? Number(dustbin.distanceCm) : null;
      const levelCm = dustbin.wasteLevelCm != null ? Number(dustbin.wasteLevelCm) : null;
      const dustbinOnline = dustbin.online !== false && fillPct != null;
      const isFull = dustbinOnline && Boolean(dustbin.isFull || fillPct >= 75);
      const state = dustbinOnline
        ? { distanceCm: distCm, wasteLevelCm: levelCm, fillPercentage: fillPct, isFull }
        : { distanceCm: null, wasteLevelCm: null, fillPercentage: null, isFull: false };

      await Device.updateState(dustbinDev.id, { online: dustbinOnline, state, last_seen_at: now });
      bus.publish(EVENTS.DEVICE_STATE, { deviceId: dustbinDev.id, roomId: room.id, online: dustbinOnline, state });

      if (isFull) {
        const isCritical = fillPct >= 95 || (distCm != null && distCm <= 30);
        await raiseAlert({
          type: 'device_fault',
          severity: isCritical ? 'critical' : 'warning',
          source: 'device',
          title: `Smart Dustbin ${isCritical ? 'Full' : 'Almost Full'} in Room ${room.number || roomNumber}`,
          message: `Dustbin capacity reached ${fillPct.toFixed(1)}% (${distCm != null ? `${distCm} cm` : '--'} clearance).`,
          roomId: room.id,
          deviceId: dustbinDev.id,
          adapterId: adapter.id,
        });
      }
    }
  }

  // Notify clients that room telemetry has refreshed
  bus.publish(EVENTS.ROOM_CHANGED, { roomId: room.id }); // one-room push, no full-board reload

  return { ok: true, roomNumber: room.number, commands: [], processedAt: now };
}

export async function processEmergencyAlert({ roomNumber, type, value, message }) {
  const cleanNum = String(roomNumber).replace(/Room\s*/i, '').trim();
  let room = await Room.findByNumber(cleanNum);
  if (!room && !isNaN(Number(cleanNum))) room = await Room.findById(Number(cleanNum));
  if (!room) room = await Room.findByNumber(roomNumber);
  if (!room) throw notFound(`Room ${roomNumber}`);

  const adapter = await getOrCreateEsp32Adapter();

  const isSmoke = type === 'smoke_alert' || (type && type.includes('smoke'));
  const severity = isSmoke ? 'critical' : 'warning';
  const title = isSmoke
    ? `URGENT: Smoke / Gas Alarm in Room ${room.number}`
    : `Hardware Alert in Room ${room.number}: ${type}`;

  const res = await raiseAlert({
    type: isSmoke ? 'device_fault' : type,
    severity,
    source: 'device',
    title,
    message: message || `Sensor reported value: ${value}`,
    roomId: room.id,
    adapterId: adapter.id,
  });

  const alertId = res?.alert?.id || res?.alertId || res;
  bus.publish(EVENTS.ROOM_CHANGED, { roomId: room.id }); // one-room push, no full-board reload
  return { ok: true, alertId, roomNumber: room.number };
}

export async function getRoomHardwareStatus(roomNumber) {
  const cleanNum = String(roomNumber).replace(/Room\s*/i, '').trim();
  let room = await Room.findByNumber(cleanNum);
  if (!room && !isNaN(Number(cleanNum))) room = await Room.findById(Number(cleanNum));
  if (!room) room = await Room.findByNumber(roomNumber);
  if (!room) throw notFound(`Room ${roomNumber}`);

  const devices = await Device.inRoomOfTypes(room.id, ['light', 'meter', 'sensor']);
  return {
    roomNumber: room.number,
    roomId: room.id,
    devices: devices.map((d) => ({
      id: d.id,
      externalId: d.external_id,
      name: d.name,
      type: d.type,
      online: d.online,
      state: d.state,
      lastSeenAt: d.last_seen_at,
    })),
  };
}

export async function toggleActuator({ roomNumber, deviceKey, state }) {
  const cleanNum = String(roomNumber).replace(/Room\s*/i, '').trim();
  let room = await Room.findByNumber(cleanNum);
  if (!room && !isNaN(Number(cleanNum))) room = await Room.findById(Number(cleanNum));
  if (!room) room = await Room.findByNumber(roomNumber);
  if (!room) throw notFound(`Room ${roomNumber}`);

  // Enqueue command for instant cloud delivery to ESP32
  enqueueCommand(room.number, deviceKey, state);

  const adapter = await getOrCreateEsp32Adapter();
  const devices = await ensureRoomDevices(room, adapter.id);

  const keyLower = String(deviceKey).toLowerCase();
  // Prefer the exact relay device the hub reports on (e.g. `fridge-106`) over older duplicates.
  const exact = devices.find((d) => d.external_id === `${canonicalRelay(keyLower)}-${room.number}`);
  const target = exact || devices.find((d) => {
    const ext = (d.external_id || '').toLowerCase();
    const name = (d.name || '').toLowerCase();
    if (keyLower === 'light' || keyLower === 'light1') return ext.includes('light') && !ext.includes('light-2') && !ext.includes('light-3') && !ext.includes('light-4');
    if (keyLower === 'ac' || keyLower === 'light2') return ext.includes('ac') || d.type === 'thermostat';
    if (keyLower === 'tv' || keyLower === 'light3') return ext.includes('tv');
    if (keyLower === 'fridge' || keyLower === 'light4') return ext.includes('fridge');
    return ext.includes(keyLower) || name.includes(keyLower);
  });

  if (target) {
    const cmd = target.type === 'thermostat' ? { power: Boolean(state), on: Boolean(state) } : { on: Boolean(state) };
    // Only the requested state: online/last_seen_at come from the hub's own telemetry. Setting them
    // here made a dashboard click look like a heartbeat and showed a dead hub as ONLINE.
    await Device.updateState(target.id, { state: cmd });
    bus.publish(EVENTS.DEVICE_STATE, { deviceId: target.id, roomId: room.id, online: true, state: cmd });
  }

  bus.publish(EVENTS.ROOM_CHANGED, { roomId: room.id }); // one-room push, no full-board reload
  return { ok: true, queued: true, roomNumber: room.number, deviceKey, state };
}
