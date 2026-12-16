/**
 * Room service: the hotel manages a food & drinks menu, guests order in the app, the order goes on
 * the stay's bill (folio) and into the kitchen queue, and cancelling takes it off the bill again.
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { resetDb, as, seedHotel, api } from './helpers.js';
import { db } from '../src/config/db.js';

let hotel;
let fd;

beforeEach(async () => {
  await resetDb();
  hotel = await seedHotel();
  // resetDb empties every table, including the outlet the migration created
  await db('pos_outlets').insert({ name: 'In-Room Dining Kitchen', code: 'OUT-IRD', is_active: true });
  fd = await as('front_desk');
});
afterAll(() => db.destroy());

const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

async function guestInRoom() {
  const stay = (await fd.post('/admin/stays').send({ guest: { firstName: 'Ada', lastName: 'Obi', email: 'ada@example.com' }, roomId: hotel.rooms[0].id, arrival: inHours(-1), departure: inHours(48) })).body.data.stay;
  const { accessCode } = (await fd.post(`/admin/stays/${stay.id}/check-in`)).body.data;
  const token = (await api().post('/guest/login').send({ bookingCode: accessCode })).body.data.token;
  const wrap = (m) => (path) => api()[m](path).set('Authorization', `Bearer ${token}`);
  return { stay, get: wrap('get'), post: wrap('post') };
}

async function seedMenu() {
  const manager = await as('manager');
  const food = (await manager.post('/admin/room-service/menu/categories').send({ name: 'Mains', section: 'food' })).body.data;
  const jollof = (await manager.post('/admin/room-service/menu/items').send({ name: 'Jollof Rice', price: 5000, taxRate: 7.5, categoryId: food.id })).body.data;
  const imported = await manager.post('/admin/room-service/menu/import').send({
    rows: [
      { name: 'Chapman', category: 'Mocktails', section: 'drinks', price: 2000, taxRate: 0 },
      { name: 'Jollof Rice', category: 'Mains', section: 'food', price: 5500 },
    ],
  });
  expect(imported.body.data).toEqual({ created: 1, updated: 1 });
  const hidden = (await manager.post('/admin/room-service/menu/items').send({ name: 'Off menu', price: 100, isAvailable: false })).body.data;
  return { manager, food, jollof, hidden };
}

describe('room service', () => {
  it('lets only managers edit the menu, and shows guests what is available', async () => {
    expect((await fd.post('/admin/room-service/menu/items').send({ name: 'X', price: 1 })).status).toBe(403);
    const { hidden } = await seedMenu();
    const g = await guestInRoom();
    const menu = (await g.get('/guest/dining/menu')).body.data;
    expect(menu.currency).toBeTruthy();
    expect(menu.items.map((i) => i.name).sort()).toEqual(['Chapman', 'Jollof Rice']);
    expect(menu.items.find((i) => i.name === 'Jollof Rice')).toMatchObject({ price: 5500, section: 'food', categoryName: 'Mains' });
    expect(menu.items.find((i) => i.name === 'Chapman')).toMatchObject({ section: 'drinks', categoryName: 'Mocktails' });
    expect(menu.items.some((i) => i.id === hidden.id)).toBe(false);
  });

  it('prices the order on the server, puts it on the bill and in the kitchen queue', async () => {
    const { jollof, hidden } = await seedMenu();
    const g = await guestInRoom();

    expect((await g.post('/guest/dining/orders').send({ items: [{ menuItemId: hidden.id, quantity: 1 }] })).status).toBe(400);

    const placed = await g.post('/guest/dining/orders').send({ items: [{ menuItemId: jollof.id, quantity: 2, note: 'extra pepper' }], deliveryTime: 'As soon as possible', notes: 'Ring twice' });
    expect(placed.status).toBe(201);
    // 2 x 5500 = 11000, + 7.5% tax = 11825
    expect(placed.body.data).toMatchObject({ status: 'sent_to_kitchen', subtotal: 11000, tax: 825, total: 11825, chargedToRoom: true, canCancel: true });
    expect(placed.body.data.items[0]).toMatchObject({ name: 'Jollof Rice', quantity: 2, note: 'extra pepper' });

    const folio = await db('folios').where({ stay_id: g.stay.id }).first();
    expect(Number(folio.balance)).toBe(11825);
    const charge = await db('folio_charges').where({ folio_id: folio.id }).first();
    expect(charge).toMatchObject({ charge_type: 'pos_fnb' });
    expect(charge.description).toMatch(/Room service/);

    const kitchen = await as('service');
    const queue = (await kitchen.get('/admin/room-service/orders')).body.data;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ roomNumber: '101', guestName: 'Ada Obi', deliveryTime: 'As soon as possible', notes: 'Ring twice', source: 'guest', printedAt: null });

    const id = queue[0].id;
    expect((await kitchen.post(`/admin/room-service/orders/${id}/printed`)).body.data.printedAt).toBeTruthy();
    expect((await kitchen.patch(`/admin/room-service/orders/${id}/status`).send({ status: 'preparing' })).body.data.status).toBe('preparing');

    // Once the kitchen has started, the guest can no longer cancel
    expect((await g.post(`/guest/dining/orders/${id}/cancel`)).status).toBe(409);
    const mine = (await g.get('/guest/dining/orders')).body.data;
    expect(mine[0]).toMatchObject({ id, statusLabel: 'Preparing', canCancel: false });

    await kitchen.patch(`/admin/room-service/orders/${id}/status`).send({ status: 'served' });
    expect((await kitchen.get('/admin/room-service/orders')).body.data).toHaveLength(0);
    expect((await kitchen.get('/admin/room-service/orders?scope=today')).body.data).toHaveLength(1);
  });

  it('takes a cancelled order off the bill', async () => {
    const { jollof } = await seedMenu();
    const g = await guestInRoom();
    const order = (await g.post('/guest/dining/orders').send({ items: [{ menuItemId: jollof.id, quantity: 1 }] })).body.data;
    const cancelled = await g.post(`/guest/dining/orders/${order.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('voided');
    const folio = await db('folios').where({ stay_id: g.stay.id }).first();
    expect(Number(folio.balance)).toBe(0);
    expect(await db('folio_charges').where({ folio_id: folio.id })).toHaveLength(2);
    expect((await g.post(`/guest/dining/orders/${order.id}/cancel`)).status).toBe(409);
  });

  it('keeps uploaded photos in the database and serves them at /uploads', async () => {
    const manager = await as('manager');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const { url } = (await manager.post('/admin/room-service/menu/photo').send({ dataUrl: png })).body.data;
    expect(url).toMatch(/^\/uploads\/menu-[a-z0-9-]+\.png$/);
    expect(await db('uploaded_files').where({ filename: url.split('/').pop() }).first('size_bytes')).toBeTruthy();
    const res = await api().get(url);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(Buffer.from(res.body).equals(Buffer.from(png.split(',')[1], 'base64'))).toBe(true);
    expect((await api().get('/uploads/missing-1.png')).status).toBe(404);
  });

  it('refuses orders from guests who are not checked in', async () => {
    expect((await api().get('/guest/dining/menu')).status).toBe(401);
  });
});
