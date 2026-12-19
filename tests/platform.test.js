import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, resetDb, tokenFor } from './helpers.js';
import { db } from '../src/config/db.js';

let staff;

beforeAll(async () => {
  staff = await resetDb();
});

afterAll(async () => {
  await db.destroy();
});

describe('Platform & Multi-Tenant Hotels', () => {
  let hotelBId;
  let hotelBAdminToken;

  it('denies hotel roles access to /platform endpoints', async () => {
    const adminToken = await tokenFor('admin');
    const res = await api().get('/platform/hotels').set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(403);
  });

  it('allows super_admin to onboard a new hotel with an initial admin', async () => {
    const superToken = await tokenFor('super_admin');
    const res = await api()
      .post('/platform/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Oceanview Resort',
        plan: 'pro',
        admin: {
          name: 'Ocean Admin',
          email: 'owner@oceanview.test',
          password: 'OceanPassword123',
        },
      });

    expect(res.status).toBe(201);
    expect(res.body.data.hotel.name).toBe('Oceanview Resort');
    expect(res.body.data.hotel.slug).toBe('oceanview-resort');
    expect(res.body.data.admin.role).toBe('admin');
    expect(res.body.data.admin.hotelId).toBe(res.body.data.hotel.id);
    hotelBId = res.body.data.hotel.id;

    // New hotel admin can log in and only sees their own hotel's staff
    const loginRes = await api().post('/staff/login').send({
      email: 'owner@oceanview.test',
      password: 'OceanPassword123',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.staff.hotelId).toBe(hotelBId);
    hotelBAdminToken = loginRes.body.data.accessToken;

    const staffListRes = await api().get('/admin/staff').set('Authorization', `Bearer ${hotelBAdminToken}`);
    expect(staffListRes.status).toBe(200);
    expect(staffListRes.body.data.items).toHaveLength(1);
    expect(staffListRes.body.data.items[0].email).toBe('owner@oceanview.test');

    // Hotel 1 admin does not see Hotel B's admin
    const hotel1Token = await tokenFor('admin');
    const hotel1Staff = await api().get('/admin/staff').set('Authorization', `Bearer ${hotel1Token}`);
    expect(hotel1Staff.status).toBe(200);
    expect(hotel1Staff.body.data.items.some((s) => s.email === 'owner@oceanview.test')).toBe(false);
  });

  it('isolates rooms and guests between hotels (both can have Room 101)', async () => {
    const hotel1Token = await tokenFor('admin');
    const r1 = await api()
      .post('/admin/rooms')
      .set('Authorization', `Bearer ${hotel1Token}`)
      .send({ number: '101', floor: 1 });
    expect(r1.status).toBe(201);

    const r2 = await api()
      .post('/admin/rooms')
      .set('Authorization', `Bearer ${hotelBAdminToken}`)
      .send({ number: '101', floor: 1 });
    expect(r2.status).toBe(201);

    const boardB = await api().get('/admin/rooms/board').set('Authorization', `Bearer ${hotelBAdminToken}`);
    expect(boardB.status).toBe(200);
    const allRoomsB = boardB.body.data.floors.flatMap((f) => f.rooms);
    expect(allRoomsB).toHaveLength(1);
    expect(allRoomsB[0].id).toBe(r2.body.data.id);

    // Hotel B cannot inspect Hotel 1's room detail
    const crossDetail = await api()
      .get(`/admin/rooms/${r1.body.data.id}`)
      .set('Authorization', `Bearer ${hotelBAdminToken}`);
    expect(crossDetail.status).toBe(404);
  });

  it('blocks hotel admin access when their hotel is suspended', async () => {
    const superToken = await tokenFor('super_admin');
    const suspendRes = await api()
      .patch(`/platform/hotels/${hotelBId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ status: 'suspended' });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.data.status).toBe('suspended');

    const blockedRes = await api().get('/admin/staff').set('Authorization', `Bearer ${hotelBAdminToken}`);
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.code).toBe('HOTEL_SUSPENDED');
  });

  it('returns platform overview metrics to super_admin', async () => {
    const superToken = await tokenFor('super_admin');
    const res = await api().get('/platform/overview').set('Authorization', `Bearer ${superToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.totalHotels).toBeGreaterThanOrEqual(2);
  });

  it('manages subscription plans, hotel subscribers, transactions, and platform gateways', async () => {
    const superToken = await tokenFor('super_admin');

    // Create a plan
    const planRes = await api()
      .post('/platform/plans')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'growth', name: 'Growth', priceMonthly: 75000, maxRooms: 60, maxStaff: 30, features: ['POS', 'IoT'] });
    expect(planRes.status).toBe(201);
    const planId = planRes.body.data.id;

    // Assign plan to Hotel B
    const subRes = await api()
      .put(`/platform/subscribers/${hotelBId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .send({ planId, status: 'active', billingCycle: 'monthly' });
    expect(subRes.status).toBe(200);
    expect(subRes.body.data.planCode).toBe('growth');

    // Record a subscription transaction
    const txRes = await api()
      .post('/platform/transactions')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotelId: hotelBId, planId, provider: 'manual', amount: 75000, currency: 'NGN', status: 'paid' });
    expect(txRes.status).toBe(201);
    expect(txRes.body.data.amount).toBe(75000);

    // Configure platform payment gateway
    const gwRes = await api()
      .put('/platform/payment-gateways/paystack')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ enabled: true, publicKey: 'pk_test_123456', secretKey: 'sk_test_1234567890' });
    expect(gwRes.status).toBe(200);
    expect(gwRes.body.data.enabled).toBe(true);
    expect(gwRes.body.data.secretKeySet).toBe(true);
  });

  it('enforces max_rooms, max_staff, and Pro/Enterprise feature gating by hotel plan', async () => {
    const superToken = await tokenFor('super_admin');
    const stdPlan = await api()
      .post('/platform/plans')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ code: 'standard', name: 'Standard', priceMonthly: 50000, maxRooms: 1, maxStaff: 1, features: [] });
    expect(stdPlan.status).toBe(201);

    const onboard = await api()
      .post('/platform/hotels')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Tiny Inn',
        plan: 'standard',
        admin: { name: 'Tiny Admin', email: 'tiny@inn.test', password: 'TinyPassword123' },
      });
    expect(onboard.status).toBe(201);

    const loginRes = await api().post('/staff/login').send({ email: 'tiny@inn.test', password: 'TinyPassword123' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.staff.hotelPlan.code).toBe('standard');
    const tinyToken = loginRes.body.data.accessToken;

    // Room limit (1 allowed)
    const r1 = await api().post('/admin/rooms').set('Authorization', `Bearer ${tinyToken}`).send({ number: '101', floor: 1 });
    expect(r1.status).toBe(201);
    const r2 = await api().post('/admin/rooms').set('Authorization', `Bearer ${tinyToken}`).send({ number: '102', floor: 1 });
    expect(r2.status).toBe(403);
    expect(r2.body.code).toBe('PLAN_LIMIT_REACHED');

    // Staff limit (1 admin already exists)
    const s2 = await api()
      .post('/admin/staff')
      .set('Authorization', `Bearer ${tinyToken}`)
      .send({ name: 'Extra', email: 'extra@inn.test', role: 'service', password: 'ExtraPassword123' });
    expect(s2.status).toBe(403);
    expect(s2.body.code).toBe('PLAN_LIMIT_REACHED');

    // Pro feature blocked on Standard
    const invBlocked = await api().get('/admin/inventory/items').set('Authorization', `Bearer ${tinyToken}`);
    expect(invBlocked.status).toBe(403);
    expect(invBlocked.body.code).toBe('PLAN_UPGRADE_REQUIRED');

    // Enterprise feature blocked on Standard
    const binBlocked = await api().get('/admin/dustbins').set('Authorization', `Bearer ${tinyToken}`);
    expect(binBlocked.status).toBe(403);
    expect(binBlocked.body.code).toBe('PLAN_UPGRADE_REQUIRED');

    // New hotel starts in 14-day trialing; expiring the trial locks all /admin/* routes
    const tinyHotelId = onboard.body.data.hotel.id;
    expect(loginRes.body.data.staff.hotelPlan.status).toBe('trialing');
    await db('hotel_subscriptions')
      .where({ hotel_id: tinyHotelId })
      .update({ current_period_end: new Date(Date.now() - 3600_000) });

    const expiredRes = await api().get('/admin/rooms/board').set('Authorization', `Bearer ${tinyToken}`);
    expect(expiredRes.status).toBe(403);
    expect(expiredRes.body.code).toBe('SUBSCRIPTION_INACTIVE');

    // Recording a paid transaction activates the subscription and restores access
    const payRes = await api()
      .post('/platform/transactions')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ hotelId: tinyHotelId, provider: 'manual', amount: 50000, currency: 'NGN', status: 'paid' });
    expect(payRes.status).toBe(201);

    const restoredRes = await api().get('/admin/rooms/board').set('Authorization', `Bearer ${tinyToken}`);
    expect(restoredRes.status).toBe(200);
  });
});
