/**
 * §3 Delivery Zones (plan cases 1-14).
 * Endpoints: /delivery/zones, /delivery/zones/:id,
 *            /delivery/zones/:id/deactivate, /delivery/zones/:id/activate
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness } from './harness.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '3';
const NAME = 'delivery-zones';

let h: Harness;
let adminToken: string;
let customerToken: string;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();

  const admin = await h.createUser({
    name: 'Admin',
    email: 'admin@test.local',
    phone: '+201000000001',
    role: 'COMPANY_OWNER',
  });
  const customer = await h.createUser({
    name: 'Customer A',
    email: 'cust-a@test.local',
    phone: '+201000000002',
    role: 'CUSTOMER',
  });

  adminToken = await h.tokenFor(admin.id);
  customerToken = await h.tokenFor(customer.id);
});

afterAll(async () => {
  const s = summary(SECTION);
  // eslint-disable-next-line no-console
  console.log(
    `SUMMARY §${SECTION}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
  );
  dump(NAME);
  await h.close();
});

const api = () => request(h.http());

describe('§3 Delivery Zones', () => {
  let zoneId: number;

  it('#1 create a valid zone', async () => {
    const res = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Menoufia', city: 'Shebin', name: 'Zone A' });

    const ok = res.status === 201 && res.body?.id;
    record({
      section: SECTION,
      no: 1,
      name: 'إنشاء Zone صحيحة',
      expected: '201 created',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: !!ok,
    });
    zoneId = res.body?.id;
    expect.soft(res.status).toBe(201);
  });

  it('#2 duplicate zone is rejected', async () => {
    const res = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Menoufia', city: 'Shebin', name: 'Zone A' });

    record({
      section: SECTION,
      no: 2,
      name: 'إنشاء Zone مكررة',
      expected: '409 Conflict',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#3 empty zone name is rejected', async () => {
    const res = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Menoufia', city: 'Shebin', name: '' });

    record({
      section: SECTION,
      no: 3,
      name: 'إنشاء Zone باسم فارغ',
      expected: '400 validation error',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 400,
    });
    expect.soft(res.status).toBe(400);
  });

  it('#4 list returns only active zones when filtered', async () => {
    const inactive = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Menoufia', city: 'Shebin', name: 'Zone Inactive' });

    await api()
      .patch(`/delivery/zones/${inactive.body.id}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`);

    const res = await api()
      .get('/delivery/zones?isActive=true')
      .set('Authorization', `Bearer ${adminToken}`);

    const allActive =
      Array.isArray(res.body) && res.body.every((z: any) => z.isActive === true);
    const includesInactive = Array.isArray(res.body)
      ? res.body.some((z: any) => z.id === inactive.body.id)
      : true;

    record({
      section: SECTION,
      no: 4,
      name: 'عرض المناطق النشطة',
      expected: 'only active zones',
      actual: `${res.status}, count=${Array.isArray(res.body) ? res.body.length : 'n/a'}, allActive=${allActive}, includesInactive=${includesInactive}`,
      ok: res.status === 200 && allActive && !includesInactive,
    });
    expect.soft(res.status).toBe(200);
    expect.soft(allActive).toBe(true);
    expect.soft(includesInactive).toBe(false);
  });

  it('#5 read an existing zone', async () => {
    const res = await api()
      .get(`/delivery/zones/${zoneId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    record({
      section: SECTION,
      no: 5,
      name: 'عرض Zone موجودة',
      expected: '200 with zone',
      actual: `${res.status}`,
      ok: res.status === 200 && res.body?.id === zoneId,
    });
    expect.soft(res.status).toBe(200);
  });

  it('#6 read a missing zone', async () => {
    const res = await api()
      .get('/delivery/zones/999999')
      .set('Authorization', `Bearer ${adminToken}`);

    record({
      section: SECTION,
      no: 6,
      name: 'عرض Zone غير موجودة',
      expected: '404',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404,
    });
    expect.soft(res.status).toBe(404);
  });

  it('#7 update a zone', async () => {
    const res = await api()
      .patch(`/delivery/zones/${zoneId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Zone A Updated' });

    record({
      section: SECTION,
      no: 7,
      name: 'تعديل Zone',
      expected: '200 with updated name',
      actual: `${res.status} name=${res.body?.name}`,
      ok: res.status === 200 && res.body?.name === 'Zone A Updated',
    });
    expect.soft(res.status).toBe(200);
    expect.soft(res.body?.name).toBe('Zone A Updated');
  });

  it('#8 update a zone to duplicate data', async () => {
    const other = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Cairo', city: 'Nasr City', name: 'Zone B' });

    const res = await api()
      .patch(`/delivery/zones/${other.body.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ governorate: 'Menoufia', city: 'Shebin', name: 'Zone A Updated' });

    record({
      section: SECTION,
      no: 8,
      name: 'تعديل Zone إلى بيانات مكررة',
      expected: '409 Conflict',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#9 deactivate a zone', async () => {
    const res = await api()
      .patch(`/delivery/zones/${zoneId}/deactivate`)
      .set('Authorization', `Bearer ${adminToken}`);

    record({
      section: SECTION,
      no: 9,
      name: 'تعطيل Zone',
      expected: 'isActive=false',
      actual: `${res.status} isActive=${res.body?.isActive}`,
      ok: res.status === 200 && res.body?.isActive === false,
    });
    expect.soft(res.body?.isActive).toBe(false);
  });

  it('#10 activate a zone', async () => {
    const res = await api()
      .patch(`/delivery/zones/${zoneId}/activate`)
      .set('Authorization', `Bearer ${adminToken}`);

    record({
      section: SECTION,
      no: 10,
      name: 'تفعيل Zone',
      expected: 'isActive=true',
      actual: `${res.status} isActive=${res.body?.isActive}`,
      ok: res.status === 200 && res.body?.isActive === true,
    });
    expect.soft(res.body?.isActive).toBe(true);
  });

  it('#11 search by governorate', async () => {
    const res = await api()
      .get('/delivery/zones?governorate=cairo')
      .set('Authorization', `Bearer ${adminToken}`);

    const matched =
      Array.isArray(res.body) &&
      res.body.length > 0 &&
      res.body.every((z: any) => z.governorate === 'Cairo');

    record({
      section: SECTION,
      no: 11,
      name: 'البحث بالمحافظة',
      expected: 'matching rows only',
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'} matched=${matched}`,
      ok: res.status === 200 && matched,
    });
    expect.soft(matched).toBe(true);
  });

  it('#12 search by city', async () => {
    const res = await api()
      .get('/delivery/zones?city=shebin')
      .set('Authorization', `Bearer ${adminToken}`);

    const matched =
      Array.isArray(res.body) &&
      res.body.length > 0 &&
      res.body.every((z: any) => z.city === 'Shebin');

    record({
      section: SECTION,
      no: 12,
      name: 'البحث بالمدينة',
      expected: 'matching rows only',
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'} matched=${matched}`,
      ok: res.status === 200 && matched,
    });
    expect.soft(matched).toBe(true);
  });

  it('#13 search by active status', async () => {
    const res = await api()
      .get('/delivery/zones?isActive=false')
      .set('Authorization', `Bearer ${adminToken}`);

    const matched =
      Array.isArray(res.body) &&
      res.body.length > 0 &&
      res.body.every((z: any) => z.isActive === false);

    record({
      section: SECTION,
      no: 13,
      name: 'البحث بحالة النشاط',
      expected: 'inactive rows only',
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'} matched=${matched}`,
      ok: res.status === 200 && matched,
    });
    expect.soft(matched).toBe(true);
  });

  it('#14 unauthorized role performs zone CRUD', async () => {
    const create = await api()
      .post('/delivery/zones')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ governorate: 'Giza', city: 'Dokki', name: 'Zone Hacked' });

    const update = await api()
      .patch(`/delivery/zones/${zoneId}`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Hacked' });

    const deactivate = await api()
      .patch(`/delivery/zones/${zoneId}/deactivate`)
      .set('Authorization', `Bearer ${customerToken}`);

    const anonymous = await api()
      .post('/delivery/zones')
      .send({ governorate: 'Giza', city: 'Haram', name: 'Zone Anon' });

    const allForbidden =
      create.status === 403 &&
      update.status === 403 &&
      deactivate.status === 403 &&
      anonymous.status === 401;

    record({
      section: SECTION,
      no: 14,
      name: 'مستخدم غير مصرح له ينفذ CRUD',
      expected: '403 for the customer, 401 for the anonymous caller',
      actual: `customer create=${create.status}, update=${update.status}, deactivate=${deactivate.status}, anonymous=${anonymous.status}`,
      ok: allForbidden,
    });
    expect.soft(create.status).toBe(403);
    expect.soft(update.status).toBe(403);
    expect.soft(deactivate.status).toBe(403);
    expect.soft(anonymous.status).toBe(401);
  });
});
