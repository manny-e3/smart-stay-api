import mqtt from 'mqtt';
import { env } from '../../config/env.js';
import { db } from '../../config/db.js';
import { acceptTelemetry, normalizeHubId } from '../../services/esp32.service.js';
import { acceptDustbinTelemetry } from '../../services/dustbin.service.js';
import { canonicalRelay, onCommand, RELAYS } from './esp32.queue.js';

/**
 * MQTT bridge for ESP32 room hubs running the MQTT firmware. Such a hub knows only its own device
 * code (SMART_XXXXXXXXXXXX), not its room: staff link the code to a room in the dashboard
 * (POST /integrations/esp32/rooms/:room/assign-hub), which stores it as the room devices'
 * capabilities.hubDeviceId.
 *
 *   <prefix>/<code>/telemetry  hub -> API   readings every 5 s, applied like HTTP telemetry
 *   <prefix>/<code>/command    API -> hub   {"command":"LIGHT_ON"} for every relay command
 *
 * Hubs on the HTTP firmware keep polling the command queue; both kinds work side by side.
 */

let client = null;
let unsubscribe = null;
const unlinkedWarnedAt = new Map(); // device code -> last "not linked to a room" warning (ms)
const lastHeardAt = new Map(); // device code -> last telemetry message (ms)

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const isOn = (v) => v === true || String(v).toUpperCase() === 'ON';

/** Turns an MQTT firmware telemetry message into the body the HTTP telemetry endpoint takes. */
export function toTelemetryBody(deviceId, msg) {
  // With no BME680 the firmware sends made-up temperature/humidity and no pressure.
  const bmeOnline = num(msg.pressure) !== null;
  // A missing PZEM is sent as 0 V (the firmware turns NaN into 0); mains never reads 0 V.
  const voltage = num(msg.voltage_v);
  const pzemOnline = voltage !== null && voltage > 0;
  // The firmware labels pzem.energy() "energy_wh", but the PZEM library returns kWh.
  const energyKwh = num(msg.energy_wh);

  const mqAqi = num(msg.aqi ?? msg.smoke_val);
  const derivedAq = msg.air_quality ?? msg.airQuality ?? (
    mqAqi !== null ? (mqAqi > 1500 ? 'Poor' : mqAqi > 900 ? 'Moderate' : 'Good') : null
  );
  const body = {
    deviceId,
    bme680: bmeOnline
      ? {
          online: true,
          temperature: num(msg.temp) !== null ? Math.round(num(msg.temp)) : null,
          humidity: num(msg.humidity) !== null ? Math.round(num(msg.humidity)) : null,
          pressure: num(msg.pressure) !== null ? Math.round(num(msg.pressure)) : null,
          gasResistance: num(msg.gas_resistance ?? msg.gasResistance),
          airQuality: derivedAq,
        }
      : { online: false, temperature: null, humidity: null, pressure: null, gasResistance: null, airQuality: null },
    pzem: pzemOnline
      ? { online: true, voltage, current: num(msg.current_a), power: num(msg.power_w), energy: energyKwh === null ? null : energyKwh * 1000, frequency: null, pf: null }
      : { online: false, voltage: null, current: null, power: null, energy: null, frequency: null, pf: null },
    mq2: { smokeValue: num(msg.smoke_val ?? msg.aqi), smokeAlert: msg.alarm === 'SMOKE_DETECTED' },
    motion: Boolean(msg.motion),
  };

  const battery = num(msg.battery_v);
  if (battery !== null) body.battery = { voltage: battery, lowBattery: battery < 3.3 };

  const dustbinFill = num(msg.dustbin?.fillPercentage ?? msg.dustbin_fill_pct);
  const dustbinDist = num(msg.dustbin?.distanceCm ?? msg.dustbin_distance_cm);
  const dustbinLevel = num(msg.dustbin?.wasteLevelCm ?? msg.dustbin_level_cm);
  if (msg.dustbin !== undefined || msg.dustbin_online !== undefined || dustbinFill !== null || dustbinDist !== null) {
    const dustbinOnline = msg.dustbin ? msg.dustbin.online !== false : Boolean(msg.dustbin_online);
    body.dustbin = dustbinOnline
      ? {
          online: true,
          distanceCm: dustbinDist,
          wasteLevelCm: dustbinLevel,
          fillPercentage: dustbinFill,
          isFull: Boolean(msg.dustbin?.isFull ?? msg.dustbin_full ?? (dustbinFill !== null && dustbinFill >= 75)),
        }
      : { online: false, distanceCm: null, wasteLevelCm: null, fillPercentage: null, isFull: false };
  }

  const relays = {};
  for (const relay of RELAYS) {
    if (msg[relay] !== undefined) relays[relay] = isOn(msg[relay]);
  }
  if (Object.keys(relays).length) body.relays = relays;

  return body;
}

/** The firmware's command for a relay switch, e.g. ('light', true) -> 'LIGHT_ON'. Null for unknown relays. */
export function toFirmwareCommand(deviceKey, state) {
  const relay = canonicalRelay(deviceKey);
  if (!RELAYS.includes(relay)) return null;
  return `${relay.toUpperCase()}_${state ? 'ON' : 'OFF'}`;
}

/** Device code of the hub linked to a room in the dashboard, or null. */
export async function findHubForRoom(roomNumber) {
  const row = await db('devices as d')
    .join('rooms as r', 'r.id', 'd.room_id')
    .where('r.number', String(roomNumber))
    .whereRaw(`JSON_EXTRACT(d.capabilities, '$.hubDeviceId') IS NOT NULL`)
    .first(db.raw(`JSON_UNQUOTE(JSON_EXTRACT(d.capabilities, '$.hubDeviceId')) as hub`));
  // Links saved before IDs were normalized may hold the network name ("smartstay-<hex>");
  // the hub listens on its device code ("SMART_<HEX>").
  return row?.hub ? normalizeHubId(row.hub) : null;
}

/** Handles one incoming MQTT message. Exported for tests. */
export async function handleMessage(topic, payload) {
  const parts = topic.split('/');
  const kind = parts.pop();
  const deviceId = parts.pop();
  if (kind !== 'telemetry' || !deviceId) return;

  let msg;
  try {
    msg = JSON.parse(payload.toString());
  } catch {
    console.warn(`[mqtt] ${deviceId}: telemetry is not valid JSON, ignored`);
    return;
  }

  if (topic.startsWith('smartstay/dustbins/')) {
    try {
      await acceptDustbinTelemetry({ ...msg, deviceId: msg.deviceId || deviceId });
    } catch (err) {
      console.error(`[mqtt] dustbin ${deviceId}: telemetry failed: ${err.message}`);
    }
    return;
  }

  // Log when a hub starts (or resumes) reporting, so the Render log shows whether hubs get through
  const now = Date.now();
  const lastHeard = lastHeardAt.get(deviceId) || 0;
  if (now - lastHeard > 2 * 60_000) console.log(`[mqtt] Receiving telemetry from hub ${deviceId}`);
  lastHeardAt.set(deviceId, now);

  try {
    await acceptTelemetry(toTelemetryBody(deviceId, msg));
  } catch (err) {
    if (err.status === 404 || err.statusCode === 404) {
      const last = unlinkedWarnedAt.get(deviceId) || 0;
      if (Date.now() - last > 10 * 60_000) {
        unlinkedWarnedAt.set(deviceId, Date.now());
        console.warn(`[mqtt] Hub ${deviceId} is not linked to a room yet: enter its code in the SmartStay dashboard.`);
      }
      return;
    }
    console.error(`[mqtt] ${deviceId}: telemetry failed: ${err.message}`);
  }
}

/** Publishes a relay command to the room's hub. Exported for tests. */
export async function pushCommand(roomNumber, deviceKey, state, publish = (t, m) => client?.publish(t, m, { qos: 1 })) {
  const command = toFirmwareCommand(deviceKey, state);
  if (!command) return null;
  const hub = await findHubForRoom(roomNumber);
  if (!hub) return null; // no MQTT hub linked: an HTTP hub collects it from the queue instead
  const topic = `${env.mqtt.topicPrefix}/${hub}/command`;
  publish(topic, JSON.stringify({ command }));
  return { topic, command };
}

export function startMqttBridge() {
  if (client) return;
  if (!env.mqtt.url) {
    if (!env.isTest) console.warn('[mqtt] MQTT_URL is empty: the bridge is off, so MQTT hubs will show offline.');
    return;
  }
  const prefix = env.mqtt.topicPrefix;

  client = mqtt.connect(env.mqtt.url, {
    clientId: `smartstay-api-${Math.random().toString(16).slice(2, 10)}`,
    username: env.mqtt.username,
    password: env.mqtt.password,
    reconnectPeriod: 5000,
    clean: true,
  });

  client.on('connect', () => {
    console.log(`[mqtt] Connected to ${env.mqtt.url}`);
    client.subscribe(`${prefix}/+/telemetry`, { qos: 0 });
    client.subscribe('smartstay/dustbins/+/telemetry', { qos: 0 });
  });
  client.on('message', (topic, payload) => {
    handleMessage(topic, payload);
  });
  client.on('error', (err) => console.error(`[mqtt] ${err.message}`));
  client.on('offline', () => console.warn(`[mqtt] Lost the connection to ${env.mqtt.url}, reconnecting...`));

  unsubscribe = onCommand((roomNumber, deviceKey, state) => {
    pushCommand(roomNumber, deviceKey, state).catch((err) => console.error(`[mqtt] command for room ${roomNumber} failed: ${err.message}`));
  });
}

export async function stopMqttBridge() {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
  if (client) await client.endAsync();
  client = null;
}
