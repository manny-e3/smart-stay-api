import { bus, EVENTS } from './eventBus.js';
import { emitToPermission, emitToStay, disconnectStay } from './socket.js';
import * as Stay from '../models/stay.model.js';
import * as Room from '../models/room.model.js';
import * as Device from '../models/device.model.js';
import * as Request from '../models/request.model.js';
import { getRoomSummary } from '../services/board.service.js';
import { getSettings } from '../services/settings.service.js';
import { GUEST_DEVICE_TYPES, roomEcoState, toGuestDevice } from '../services/controls.service.js';
import { roomStatusOf } from '../services/roomStatus.service.js';
import { toGuestRequest } from '../services/requests.service.js';

/**
 * Connects domain events to live updates over Socket.IO.
 *
 * Staff dashboard (default namespace), sent to the roles allowed to see them:
 *   board:room       { room summary }             - one room changed (board:read)
 *   board:refresh    {}                           - reload the whole board (board:read)
 *   request:created  { request }                  - new request; play the sound (requests:read)
 *   request:updated  { request }                  - status, assignee or escalation changed (requests:read)
 *   alert:created    { alert }                    - (alerts:read)
 *   alert:updated    { alert }                    - grouped repeat or resolved (alerts:read)
 *   feedback:created { feedback }                 - (feedback:read)
 *   adapter:health   { adapterId, from, to }      - (mapping:manage)
 *   rule:run         { ruleId, run }              - (rules:manage)
 *   stay:updated     { stayId, action }           - booking changed; reload it (stays:read)
 *   roomservice:order { action, order }           - room service order placed or moved on; print / refresh (roomservice:read)
 *   notification     { title, body, data }        - toast or browser notification
 *
 * Guest app ("/guest" namespace), sent only to the stay's own phones:
 *   device:state     { guest device }             - a light, AC, curtain, TV or speaker changed
 *   room:status      { dnd, cleaningRequested, cleaningRequestedAt, eco }
 *   request:updated  { guest request }            - status of one of their requests changed
 *   stay:moved       { roomNumber }               - reload /guest/me, /guest/devices and /guest/key
 *   dining:order     { order }                    - status of one of their room service orders changed
 *   session:ended    { reason }                   - checked out or access reset; sign in again
 */

// Several events for the same room within a short window are sent as one update.
const BOARD_DEBOUNCE_MS = 250;
const pending = new Map();

// "Reload the whole board" is expensive for every open dashboard, so bursts of BOARD_CHANGED
// are coalesced: at most one board:refresh per window, sent at the end of the burst.
const BOARD_REFRESH_COALESCE_MS = 1500;
let refreshTimer = null;
function scheduleBoardRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    emitToPermission('board:read', 'board:refresh', {});
  }, BOARD_REFRESH_COALESCE_MS);
}

const stayInRoom = (roomId) => Stay.findCheckedInForRoom(roomId);

async function pushGuestRoomStatus(roomId) {
  const stay = await stayInRoom(roomId);
  if (!stay) return;
  const [room, eco] = await Promise.all([Room.findById(roomId), roomEcoState(roomId)]);
  const { cleaningRequestId, ...status } = roomStatusOf(room); // eslint-disable-line no-unused-vars
  emitToStay(stay.id, 'room:status', { ...status, eco });
}

function scheduleRoomUpdate(roomId) {
  if (pending.has(roomId)) return;
  pending.set(
    roomId,
    setTimeout(async () => {
      pending.delete(roomId);
      try {
        const summary = await getRoomSummary(roomId);
        if (summary) emitToPermission('board:read', 'board:room', summary, summary.hotelId);
        await pushGuestRoomStatus(roomId);
      } catch (err) {
        console.error('[board] room update failed:', err.message);
      }
    }, BOARD_DEBOUNCE_MS),
  );
}

async function pushGuestDevice({ deviceId, roomId, type }) {
  if (!roomId || !GUEST_DEVICE_TYPES.includes(type)) return;
  const stay = await stayInRoom(roomId);
  if (!stay) return;
  const device = await Device.findWithState(deviceId);
  if (device) emitToStay(stay.id, 'device:state', toGuestDevice(device, await getSettings()));
}

async function pushGuestRequest(request) {
  if (!request?.stayId) return;
  const row = await Request.findWithRoomNumber(request.id);
  if (row) emitToStay(request.stayId, 'request:updated', toGuestRequest(row));
}

async function onStayChanged(e) {
  emitToPermission('stays:read', 'stay:updated', e, e.hotelId ?? null);
  if (e.action === 'created' && e.actorType === 'guest') {
    emitToPermission(
      'stays:read',
      'notification',
      {
        title: 'New Mobile Reservation',
        body: 'A guest just booked a room from the mobile app.',
        data: { stayId: e.stayId, action: e.action },
      },
      e.hotelId ?? null,
    );
  }
  if (e.action === 'checked_out' || e.action === 'guest_access_reset') {
    emitToStay(e.stayId, 'session:ended', { reason: e.action });
    disconnectStay(e.stayId);
  } else if (e.action === 'moved') {
    const stay = await Stay.findRoomNumber(e.stayId);
    emitToStay(e.stayId, 'stay:moved', { roomNumber: stay?.number });
  }
}

let registered = false;

export function registerListeners() {
  if (registered) return;
  registered = true;
  bus.on(EVENTS.ROOM_CHANGED, ({ roomId }) => scheduleRoomUpdate(roomId));
  bus.on(EVENTS.BOARD_CHANGED, () => scheduleBoardRefresh());
  bus.on(EVENTS.DUSTBIN_UPDATED, (dustbin) => emitToPermission('board:read', 'dustbin:updated', dustbin));
  bus.on(EVENTS.REQUEST_CREATED, (request) => emitToPermission('requests:read', 'request:created', request));
  bus.on(EVENTS.REQUEST_UPDATED, (request) => {
    emitToPermission('requests:read', 'request:updated', request);
    return pushGuestRequest(request);
  });
  bus.on(EVENTS.ALERT_CREATED, (alert) => emitToPermission('alerts:read', 'alert:created', alert));
  bus.on(EVENTS.ALERT_UPDATED, (alert) => emitToPermission('alerts:read', 'alert:updated', alert));
  bus.on(EVENTS.FEEDBACK_CREATED, (feedback) => emitToPermission('feedback:read', 'feedback:created', feedback));
  bus.on(EVENTS.ADAPTER_HEALTH_CHANGED, (e) => emitToPermission('mapping:manage', 'adapter:health', e));
  bus.on(EVENTS.RULE_RUN, (e) => emitToPermission('rules:manage', 'rule:run', e));
  bus.on(EVENTS.STAY_CHANGED, onStayChanged);
  bus.on(EVENTS.DEVICE_STATE, pushGuestDevice);
  bus.on(EVENTS.ROOM_SERVICE_ORDER, ({ action, order }) => {
    emitToPermission('roomservice:read', 'roomservice:order', { action, order });
    if (order.stayId) emitToStay(order.stayId, 'dining:order', { order });
  });
}

export function clearPendingRoomUpdates() {
  for (const t of pending.values()) clearTimeout(t);
  pending.clear();
}
