/**
 * Smoke test for guest onboarding (state, nationality, ID), room discounts, payment gateways
 * (Paystack + Flutterwave), the booking payment flow and guest store-item requests.
 * Runs against the TEST database with both providers' APIs mocked. (The vitest runner is broken in this
 * environment, so this script exercises the same flow with node:assert.)
 *
 *   node scripts/guest-flows-smoke.mjs
 */
process.env.NODE_ENV = 'test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const { env } = await import('../src/config/env.js');
const mysql = (await import('mysql2/promise')).default;
const c0 = await mysql.createConnection({ host: env.db.host, port: env.db.port, user: env.db.user, password: env.db.password });
await c0.query('CREATE DATABASE IF NOT EXISTS `' + env.db.database + '`');
await c0.end();
const { db } = await import('../src/config/db.js');
await db.migrate.latest();
const { resetDb, seedHotel, api, as } = await import('../tests/helpers.js');
const { clearGatewayCache } = await import('../src/services/paymentGateways.service.js');

const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

// ---- mock both providers ----
const realFetch = globalThis.fetch;
env.paystack.secretKey = ''; // make sure only admin-saved keys are used
const state = { status: 'success', amountOverride: null, refunds: [], amounts: {}, currencies: {}, keysSeen: [] };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const auth = opts.headers?.Authorization || '';
  if (u.startsWith('https://api.paystack.co')) {
    state.keysSeen.push(auth);
    if (auth.includes('sk_test_bad')) return json({ status: false, message: 'Invalid key' }, 401);
    if (u.includes('/transaction?perPage')) return json({ status: true, data: [] });
    if (u.endsWith('/transaction/initialize')) {
      const b = JSON.parse(opts.body);
      state.amounts[b.reference] = b.amount;
      state.currencies[b.reference] = b.currency;
      return json({ status: true, data: { authorization_url: `https://checkout.paystack.com/${b.reference}`, access_code: 'AC', reference: b.reference } });
    }
    if (u.includes('/transaction/verify/')) {
      const ref = decodeURIComponent(u.split('/').pop());
      return json({ status: true, data: { id: 99, status: state.status, reference: ref, amount: state.amountOverride ?? state.amounts[ref], currency: state.currencies[ref], channel: 'card', paid_at: new Date().toISOString(), gateway_response: 'Approved', authorization: { last4: '4081' } } });
    }
    if (u.endsWith('/refund')) {
      state.refunds.push(JSON.parse(opts.body).transaction);
      return json({ status: true, data: {} });
    }
  }
  if (u.startsWith('https://api.flutterwave.com')) {
    if (u.endsWith('/balances')) return json({ status: 'success', data: [] });
    if (u.endsWith('/payments')) {
      const b = JSON.parse(opts.body);
      state.amounts[b.tx_ref] = Math.round(b.amount * 100);
      state.currencies[b.tx_ref] = b.currency;
      return json({ status: 'success', data: { link: `https://checkout.flutterwave.com/v3/hosted/pay/${b.tx_ref}` } });
    }
    if (u.includes('/transactions/verify_by_reference')) {
      const ref = decodeURIComponent(new URL(u).searchParams.get('tx_ref'));
      if (state.status !== 'success') return json({ status: 'error', message: 'No transaction was found for this id' }, 400);
      return json({ status: 'success', data: { id: 777, tx_ref: ref, status: 'successful', amount: (state.amountOverride ?? state.amounts[ref]) / 100, currency: state.currencies[ref], payment_type: 'card', card: { last_4digits: '5555' }, created_at: new Date().toISOString() } });
    }
    if (u.includes('/refund')) {
      state.refunds.push(u);
      return json({ status: 'success', data: {} });
    }
  }
  return realFetch(url, opts);
};

const ok = (msg) => console.log('✓', msg);

try {
  await resetDb();
  clearGatewayCache();
  await seedHotel({ guestDevices: true });
  const admin = await as('admin');
  const manager = await as('manager');
  const guest = { phone: '+2348000000000' };
  const count = async () => Number((await db('stays').count({ n: '*' }).first()).n);

  // ---------- onboarding: state, nationality, ID photo ----------
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
  const reg = (fields, withId = true) => {
    let r = api().post('/guest/register');
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return withId ? r.attach('idDocument', fakeJpeg, { filename: 'id.jpg', contentType: 'image/jpeg' }) : r;
  };
  const base = { firstName: 'Musa', lastName: 'Bello', email: 'musa@example.com', password: 'secret12', state: 'Lagos', nationality: 'Nigerian', idType: 'passport' };
  assert.equal((await reg({ ...base, state: '' })).status, 400);
  const noId = await reg(base, false);
  assert.equal(noId.status, 400);
  assert.equal(noId.body.code, 'ID_REQUIRED');
  const notImage = await api().post('/guest/register').field('firstName', 'A').field('lastName', 'B').field('email', 'x@example.com').field('password', 'secret12').field('state', 'Lagos').field('nationality', 'Nigerian').attach('idDocument', Buffer.from('not an image at all, just text'), { filename: 'id.jpg', contentType: 'image/jpeg' });
  assert.equal(notImage.status, 400);
  const registered = await reg(base);
  assert.equal(registered.status, 201, JSON.stringify(registered.body));
  assert.equal(registered.body.data.guest.idOnFile, true);
  assert.equal(registered.body.data.guest.state, 'Lagos');
  assert.equal(registered.body.data.guest.nationality, 'Nigerian');
  const guestToken = registered.body.data.session.token;
  ok('registration needs state, nationality and a real ID image; saved on the account');

  const book = (body) => api().post('/guest/bookings').set('Authorization', `Bearer ${guestToken}`).send(body);
  assert.equal((await api().post('/guest/bookings').send({ roomType: 'Standard', arrival: inHours(48), departure: inHours(72) })).status, 401);
  ok('booking without signing in → 401');

  // An older account without an ID must add one before booking.
  const bcrypt = (await import('bcryptjs')).default;
  await db('guests').insert({ first_name: 'Old', last_name: 'Timer', email: 'old@example.com', password_hash: await bcrypt.hash('secret12', 4) });
  const oldToken = (await api().post('/guest/login').send({ email: 'old@example.com', password: 'secret12' })).body.data.token;
  const oldBook = await api().post('/guest/bookings').set('Authorization', `Bearer ${oldToken}`).send({ roomType: 'Standard', arrival: inHours(48), departure: inHours(72), paymentMethod: 'pay_at_hotel' });
  assert.equal(oldBook.status, 403);
  assert.equal(oldBook.body.code, 'ID_REQUIRED');
  const up = await api().post('/guest/account/id-document').set('Authorization', `Bearer ${oldToken}`).field('idType', 'national_id').field('state', 'Abuja').field('nationality', 'Nigerian').attach('idDocument', fakeJpeg, { filename: 'id.jpg', contentType: 'image/jpeg' });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.data.idOnFile, true);
  assert.equal((await api().get('/guest/account').set('Authorization', `Bearer ${oldToken}`)).body.data.state, 'Abuja');
  ok('existing account without ID → 403 ID_REQUIRED, then uploads ID and can proceed');

  // Staff can view the ID through a signed, expiring link.
  const fd = await as('front_desk');
  const detail = (await fd.get(`/admin/guests/${registered.body.data.guest.id}`)).body.data;
  assert.equal(detail.idOnFile, true);
  assert.ok(detail.identity?.url?.startsWith('/media/guest-ids/'));
  const img = await api().get(detail.identity.url);
  assert.equal(img.status, 200);
  assert.equal(img.headers['content-type'], 'image/jpeg');
  assert.equal((await api().get(`/media/guest-ids/${registered.body.data.guest.id}`)).status, 403);
  ok('front desk sees state/nationality and the ID photo via a signed link; unsigned link refused');

  // ---------- room type discount ----------
  const rates = (await admin.get('/admin/rooms/types')).body.data;
  const std = rates.find((r) => r.name === 'Standard');
  assert.ok(std, JSON.stringify(rates));
  assert.equal((await manager.patch(`/admin/rooms/types/${std.id}`).send({ discountPercent: 95 })).status, 400);
  const disc = await manager.patch(`/admin/rooms/types/${std.id}`).send({ basePrice: 200, discountPercent: 25 });
  assert.equal(disc.status, 200, JSON.stringify(disc.body));
  assert.equal(disc.body.data.discountedPrice, 150);
  assert.equal((await fd.get('/admin/rooms/types')).status, 403);
  const stdItem = (await api().get('/guest/rooms/catalog')).body.data.catalog.find((c) => c.roomType === 'Standard');
  assert.equal(stdItem.basePrice, 200);
  assert.equal(stdItem.discountPercent, 25);
  assert.equal(stdItem.price, 150);
  const discounted = await book({ roomType: 'Standard', arrival: inHours(240), departure: inHours(288), paymentMethod: 'pay_at_hotel' });
  assert.equal(discounted.status, 201, JSON.stringify(discounted.body));
  assert.equal(discounted.body.data.ratePerNight, 150);
  assert.equal(discounted.body.data.originalRate, 200);
  assert.equal(discounted.body.data.discountAmount, 100);
  assert.equal(discounted.body.data.subtotal, 300);
  assert.equal(discounted.body.data.guest.email, 'musa@example.com');
  ok('25% Standard discount: catalog shows 200 → 150, booking charged 150/night (managers set it, front desk cannot)');
  await manager.patch(`/admin/rooms/types/${std.id}`).send({ discountPercent: 0 });

  // ---------- admin: gateways start off ----------
  let g = (await admin.get('/admin/payments/gateways')).body.data;
  assert.equal(g.gateways.length, 2);
  assert.ok(g.gateways.every((x) => !x.enabled && !x.secretKeySet));
  assert.equal((await manager.get('/admin/payments/gateways')).status, 403);
  assert.equal((await manager.get('/admin/payments/transactions')).status, 200);
  ok('admin sees both gateways off; managers can read payments but not manage gateways');

  let cat = (await api().get('/guest/rooms/catalog')).body.data;
  assert.deepEqual(cat.paymentOptions.providers, []);
  assert.equal(cat.paymentOptions.payAtHotel, true);
  ok('guest catalog offers only pay at hotel');

  // ---------- admin: validation ----------
  assert.equal((await admin.put('/admin/payments/gateways/paystack').send({ enabled: true })).status, 400);
  assert.equal((await admin.put('/admin/payments/gateways/paystack').send({ secretKey: 'nonsense' })).status, 400);
  assert.equal((await admin.post('/admin/payments/gateways/paystack/test').send({ secretKey: 'sk_test_bad' })).status, 400);
  ok('cannot enable without keys; bad key format rejected; bad key fails the connection test');

  // ---------- admin: save + enable Paystack ----------
  assert.equal((await admin.post('/admin/payments/gateways/paystack/test').send({ secretKey: 'sk_test_good123' })).body.data.mode, 'test');
  const saved = await admin.put('/admin/payments/gateways/paystack').send({ enabled: true, publicKey: 'pk_test_abc', secretKey: 'sk_test_good123' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const ps = saved.body.data.gateways.find((x) => x.provider === 'paystack');
  assert.equal(ps.enabled, true);
  assert.equal(ps.secretKeyHint, '••••d123');
  assert.equal(ps.mode, 'test');
  assert.ok(!JSON.stringify(saved.body).includes('sk_test_good123'));
  const row = await db('payment_gateways').where({ provider: 'paystack' }).first();
  assert.ok(row.secret_key_enc && !row.secret_key_enc.includes('sk_test'));
  ok('Paystack saved: secret encrypted in DB, only a hint returned, mode detected');

  // Saving without a secret keeps the old one
  await admin.put('/admin/payments/gateways/paystack').send({ publicKey: 'pk_test_abc2' });
  assert.equal((await admin.get('/admin/payments/gateways')).body.data.gateways.find((x) => x.provider === 'paystack').secretKeyHint, '••••d123');
  ok('saving without a secret keeps the stored secret');

  // ---------- admin: Flutterwave needs a webhook hash ----------
  assert.equal((await admin.put('/admin/payments/gateways/flutterwave').send({ enabled: true, publicKey: 'FLWPUBK_TEST-x', secretKey: 'FLWSECK_TEST-abc' })).status, 400);
  const fw = await admin.put('/admin/payments/gateways/flutterwave').send({ enabled: true, publicKey: 'FLWPUBK_TEST-x', secretKey: 'FLWSECK_TEST-abc', webhookSecret: 'my-hash' });
  assert.equal(fw.status, 200, JSON.stringify(fw.body));
  ok('Flutterwave requires the webhook secret hash, then saves');

  // ---------- currency + catalog ----------
  await admin.put('/admin/payments/settings').send({ currency: 'NGN', payAtHotelEnabled: true });
  cat = (await api().get('/guest/rooms/catalog')).body.data;
  assert.equal(cat.currency, 'NGN');
  assert.deepEqual(cat.paymentOptions.providers.map((p) => p.id), ['paystack', 'flutterwave']);
  ok('catalog now offers Paystack and Flutterwave in NGN');

  // ---------- Paystack booking ----------
  const before = await count();
  const init = await book({ roomType: 'Standard', arrival: inHours(-1), departure: inHours(24), guest, paymentMethod: 'paystack', returnUrl: 'smartstay://payment' });
  assert.equal(init.status, 200, JSON.stringify(init.body));
  assert.equal(await count(), before);
  assert.ok(state.keysSeen.at(-1).includes('sk_test_good123'));
  const ref = init.body.data.reference;
  const paid = await api().post('/guest/payments/verify').send({ reference: ref });
  assert.equal(paid.body.data.status, 'paid', JSON.stringify(paid.body));
  assert.ok(paid.body.data.booking.token);
  assert.equal(paid.body.data.booking.paymentMethod, 'paystack');
  assert.equal((await api().post('/guest/payments/verify').send({ reference: ref })).body.data.booking.token, null);
  ok('Paystack: checkout → verify → checked in, session issued once, admin-saved key used');

  const body = JSON.stringify({ event: 'charge.success', data: { reference: ref } });
  assert.equal((await api().post('/guest/payments/paystack/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', 'nope').send(body)).status, 401);
  const sig = crypto.createHmac('sha512', 'sk_test_good123').update(body).digest('hex');
  assert.equal((await api().post('/guest/payments/paystack/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', sig).send(body)).status, 200);
  assert.equal(await count(), before + 1);
  ok('Paystack webhook signed with the admin-saved secret; no duplicate booking');

  // ---------- Flutterwave booking (webhook first) ----------
  state.status = 'pending';
  const fInit = await book({ roomType: 'Standard', arrival: inHours(-1), departure: inHours(20), paymentMethod: 'flutterwave', returnUrl: 'smartstay://payment' });
  assert.equal(fInit.status, 200, JSON.stringify(fInit.body));
  assert.ok(fInit.body.data.authorizationUrl.includes('flutterwave.com'));
  const fRef = fInit.body.data.reference;
  assert.equal((await api().post('/guest/payments/verify').send({ reference: fRef })).body.data.status, 'pending');
  state.status = 'success';
  const fBody = JSON.stringify({ event: 'charge.completed', data: { tx_ref: fRef, status: 'successful', id: 777 } });
  assert.equal((await api().post('/guest/payments/flutterwave/webhook').set('Content-Type', 'application/json').set('verif-hash', 'wrong').send(fBody)).status, 401);
  assert.equal((await api().post('/guest/payments/flutterwave/webhook').set('Content-Type', 'application/json').set('verif-hash', 'my-hash').send(fBody)).status, 200);
  const fPaid = await api().post('/guest/payments/verify').send({ reference: fRef });
  assert.equal(fPaid.body.data.status, 'paid');
  assert.equal(fPaid.body.data.booking.cardLast4, '5555');
  assert.ok(fPaid.body.data.booking.token);
  ok('Flutterwave: pending until paid, webhook (verif-hash) books it, app still gets its session');

  const cb = await api().get(`/guest/payments/flutterwave/callback?status=cancelled&tx_ref=${fRef}`);
  assert.ok(cb.text.includes('cancelled=1'));
  ok('Flutterwave cancel redirect carries cancelled=1 back to the app');

  // ---------- refund on amount mismatch (Flutterwave refunds by transaction id) ----------
  const f2 = await book({ roomType: 'Standard', arrival: inHours(48), departure: inHours(72), guest, paymentMethod: 'flutterwave' });
  state.amountOverride = 100;
  assert.equal((await api().post('/guest/payments/verify').send({ reference: f2.body.data.reference })).body.data.status, 'refunded');
  assert.ok(state.refunds.some((r) => String(r).includes('/transactions/777/refund')));
  state.amountOverride = null;
  ok('wrong amount → refunded via Flutterwave transaction id');

  // ---------- switching off ----------
  await admin.put('/admin/payments/gateways/paystack').send({ enabled: false });
  assert.equal((await book({ roomType: 'Standard', arrival: inHours(48), departure: inHours(72), guest, paymentMethod: 'paystack' })).status, 503);
  await admin.put('/admin/payments/settings').send({ payAtHotelEnabled: false });
  assert.equal((await book({ roomType: 'Standard', arrival: inHours(48), departure: inHours(72), guest, paymentMethod: 'pay_at_hotel' })).status, 400);
  cat = (await api().get('/guest/rooms/catalog')).body.data;
  assert.deepEqual(cat.paymentOptions, { providers: [{ id: 'flutterwave', label: 'Flutterwave', description: 'Card, bank transfer, USSD or mobile money' }], payAtHotel: false });
  ok('disabled Paystack → 503; disabled pay at hotel → 400; catalog reflects it');


  // ---------- store inventory: admin + guest item requests ----------
  const mgr = await as('manager');
  const svc = await as('service');
  const newItem = await mgr.post('/admin/inventory/items').send({ sku: 'TOOTHKIT', name: 'Toothbrush kit', unit: 'pcs', parLevel: 20, minReorderLevel: 5, unitCost: 500, currentStock: 3, guestRequestable: true, guestMaxQty: 2 });
  assert.ok([200, 201].includes(newItem.status), JSON.stringify(newItem.body));
  const itemId = newItem.body.data?.id ?? newItem.body.data?.item?.id;
  assert.ok(itemId, JSON.stringify(newItem.body));
  assert.equal((await svc.post('/admin/inventory/items').send({ sku: 'X1', name: 'X', unit: 'pcs' })).status, 403);
  ok('manager creates a guest-requestable item; service staff cannot create items');

  const storeList = (await api().get('/guest/store-items').set('Authorization', `Bearer ${guestToken}`)).body.data;
  const kit = storeList.find((i) => i.id === itemId);
  assert.ok(kit, JSON.stringify(storeList));
  assert.equal(kit.maxQty, 2);
  const tooMany = await api().post('/guest/item-requests').set('Authorization', `Bearer ${guestToken}`).send({ items: [{ itemId, quantity: 3 }] });
  assert.equal(tooMany.status, 400);
  const itemReq = await api().post('/guest/item-requests').set('Authorization', `Bearer ${guestToken}`).send({ items: [{ itemId, quantity: 2 }], note: 'Please knock' });
  assert.equal(itemReq.status, 201, JSON.stringify(itemReq.body));
  ok('checked-in guest sees the item (max 2), asking for 3 is refused, asking for 2 creates a request');

  const reqId = itemReq.body.data.id;
  const done = await svc.patch(`/admin/requests/${reqId}`).send({ status: 'done' });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const stockAfter = (await db('inventory_items').where({ id: itemId }).first()).current_stock;
  assert.equal(Number(stockAfter), 1);
  const issued = await db('inventory_transactions').where({ item_id: itemId, type: 'guest_issue' }).first();
  assert.equal(Math.abs(Number(issued.quantity)), 2);
  ok('staff mark it done → stock 3 → 1 with a guest_issue movement');

  // Out of stock at delivery time: the request can't be completed and stock stays put.
  const req2 = await api().post('/guest/item-requests').set('Authorization', `Bearer ${guestToken}`).send({ items: [{ itemId, quantity: 1 }] });
  assert.equal(req2.status, 201, JSON.stringify(req2.body));
  await mgr.post('/admin/inventory/transactions').send({ itemId, type: 'adjustment', quantity: -1, notes: 'count' });
  const blocked = await svc.patch(`/admin/requests/${req2.body.data.id}`).send({ status: 'done' });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.notEqual((await db('requests').where({ id: req2.body.data.id }).first()).status, 'done');
  assert.equal(Number((await db('inventory_items').where({ id: itemId }).first()).current_stock), 0);
  assert.ok(!(await api().get('/guest/store-items').set('Authorization', `Bearer ${guestToken}`)).body.data.some((i) => i.id === itemId));
  ok('no stock left → completing the request is refused (409), item hidden from guests');
  // ---------- admin payments list + audit ----------
  const list = (await admin.get('/admin/payments/transactions')).body.data;
  assert.ok(list.length >= 3);
  assert.ok(list.some((t) => t.status === 'fulfilled' && t.provider === 'flutterwave'));
  assert.ok(list.some((t) => t.status === 'refunded'));
  const audits = await db('audit_logs').where('action', 'payments.gateway_update').count({ n: '*' }).first().catch(() => null);
  if (audits) assert.ok(Number(audits.n) >= 1);
  ok('admin payments list shows fulfilled and refunded payments');

  console.log('\nALL PAYMENT CHECKS PASSED');
} catch (err) {
  console.error('FAILED:', err);
  process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
  await db.destroy();
}
