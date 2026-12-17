/**
 * §4 User Addresses (plan cases 1-12).
 * Endpoints: /delivery/addresses (GET, POST), /delivery/addresses/:id (PATCH, DELETE)
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness } from './harness.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '4';
const NAME = 'user-addresses';

let h: Harness;
let customerAToken: string;
let customerBToken: string;
let customerAId: number;
let customerBId: number;
let activeZoneId: number;
let inactiveZoneId: number;

const baseAddress = {
  label: 'HOME',
  street: 'El Geish St',
  buildingNumber: '12',
  latitude: 30.55,
  longitude: 31.01,
};

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();

  const a = await h.createUser({
    name: 'Customer A',
    email: 'cust-a@test.local',
    phone: '+201000000101',
    role: 'CUSTOMER',
  });
  const b = await h.createUser({
    name: 'Customer B',
    email: 'cust-b@test.local',
    phone: '+201000000102',
    role: 'CUSTOMER',
  });

  customerAId = a.id;
  customerBId = b.id;
  customerAToken = await h.tokenFor(a.id);
  customerBToken = await h.tokenFor(b.id);

  const zone = await h.createZone({
    governorate: 'Menoufia',
    city: 'Shebin',
    name: 'Zone Active',
  });
  const inactive = await h.createZone({
    governorate: 'Menoufia',
    city: 'Shebin',
    name: 'Zone Inactive',
    isActive: false,
  });

  activeZoneId = zone.id;
  inactiveZoneId = inactive.id;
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

describe('§4 User Addresses', () => {
  let firstId: number;
  let secondId: number;
  let customerBAddressId: number;

  it('#1 first address becomes primary', async () => {
    const res = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ ...baseAddress, zoneId: activeZoneId });

    firstId = res.body?.id;

    record({
      section: SECTION,
      no: 1,
      name: 'إنشاء أول عنوان',
      expected: '201 and isPrimary=true',
      actual: `${res.status} isPrimary=${res.body?.isPrimary}`,
      ok: res.status === 201 && res.body?.isPrimary === true,
    });
    expect.soft(res.status).toBe(201);
    expect.soft(res.body?.isPrimary).toBe(true);
  });

  it('#2 second address is not primary', async () => {
    const res = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        ...baseAddress,
        label: 'WORK',
        street: 'Gomhoria St',
        zoneId: activeZoneId,
      });

    secondId = res.body?.id;

    record({
      section: SECTION,
      no: 2,
      name: 'إنشاء عنوان ثانٍ',
      expected: '201 and isPrimary=false',
      actual: `${res.status} isPrimary=${res.body?.isPrimary}`,
      ok: res.status === 201 && res.body?.isPrimary === false,
    });
    expect.soft(res.status).toBe(201);
    expect.soft(res.body?.isPrimary).toBe(false);
  });

  it('#3 create with isPrimary=true takes over primary', async () => {
    const res = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        ...baseAddress,
        label: 'OTHER',
        street: 'Tala St',
        zoneId: activeZoneId,
        isPrimary: true,
      });

    const previous = await h.prisma.userAddress.findUnique({
      where: { id: firstId },
    });

    const primaries = await h.prisma.userAddress.count({
      where: { userId: customerAId, isPrimary: true },
    });

    record({
      section: SECTION,
      no: 3,
      name: 'إنشاء عنوان مع isPrimary = true',
      expected: 'new is primary, old cleared, exactly one primary',
      actual: `${res.status} newPrimary=${res.body?.isPrimary}, oldPrimary=${previous?.isPrimary}, primaryCount=${primaries}`,
      ok:
        res.status === 201 &&
        res.body?.isPrimary === true &&
        previous?.isPrimary === false &&
        primaries === 1,
    });
    expect.soft(res.body?.isPrimary).toBe(true);
    expect.soft(previous?.isPrimary).toBe(false);
    expect.soft(primaries).toBe(1);
  });

  it('#4 setting a new primary clears the old one', async () => {
    const res = await api()
      .patch(`/delivery/addresses/${firstId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ isPrimary: true });

    const others = await h.prisma.userAddress.findMany({
      where: { userId: customerAId, id: { not: firstId } },
    });
    const primaries = await h.prisma.userAddress.count({
      where: { userId: customerAId, isPrimary: true },
    });

    record({
      section: SECTION,
      no: 4,
      name: 'تعيين عنوان جديد Primary',
      expected: 'target primary, others not, exactly one primary',
      actual: `${res.status} targetPrimary=${res.body?.isPrimary}, othersPrimary=${others.map((o) => o.isPrimary).join(',')}, primaryCount=${primaries}`,
      ok:
        res.status === 200 &&
        res.body?.isPrimary === true &&
        others.every((o) => !o.isPrimary) &&
        primaries === 1,
    });
    expect.soft(res.body?.isPrimary).toBe(true);
    expect.soft(primaries).toBe(1);
  });

  it('#5 update address fields', async () => {
    const res = await api()
      .patch(`/delivery/addresses/${secondId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ street: 'Updated Street', floor: '3' });

    record({
      section: SECTION,
      no: 5,
      name: 'تعديل العنوان',
      expected: '200 with updated street',
      actual: `${res.status} street=${res.body?.street} floor=${res.body?.floor}`,
      ok:
        res.status === 200 &&
        res.body?.street === 'Updated Street' &&
        res.body?.floor === '3',
    });
    expect.soft(res.status).toBe(200);
    expect.soft(res.body?.street).toBe('Updated Street');
  });

  it('#6 update with a missing zone', async () => {
    const res = await api()
      .patch(`/delivery/addresses/${secondId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ zoneId: 999999 });

    record({
      section: SECTION,
      no: 6,
      name: 'تعديل Zone غير موجودة',
      expected: '404',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404,
    });
    expect.soft(res.status).toBe(404);
  });

  it('#7 using an inactive zone', async () => {
    const create = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ ...baseAddress, zoneId: inactiveZoneId });

    const update = await api()
      .patch(`/delivery/addresses/${secondId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ zoneId: inactiveZoneId });

    record({
      section: SECTION,
      no: 7,
      name: 'استخدام Zone غير نشطة',
      expected: '400 on create and on update',
      actual: `create=${create.status}, update=${update.status}`,
      ok: create.status === 400 && update.status === 400,
    });
    expect.soft(create.status).toBe(400);
    expect.soft(update.status).toBe(400);
  });

  it('#8 deleting the primary keeps a primary', async () => {
    const before = await h.prisma.userAddress.findMany({
      where: { userId: customerAId },
      orderBy: { id: 'asc' },
    });
    const primary = before.find((a) => a.isPrimary)!;

    const res = await api()
      .delete(`/delivery/addresses/${primary.id}`)
      .set('Authorization', `Bearer ${customerAToken}`);

    const after = await h.prisma.userAddress.findMany({
      where: { userId: customerAId },
    });
    const primaryCount = after.filter((a) => a.isPrimary).length;

    record({
      section: SECTION,
      no: 8,
      name: 'حذف/تغيير العنوان الأساسي',
      expected: '200 and exactly one primary remains',
      actual: `${res.status} remaining=${after.length}, primaryCount=${primaryCount}`,
      ok: res.status === 200 && primaryCount === 1,
    });
    expect.soft(res.status).toBe(200);
    expect.soft(primaryCount).toBe(1);
  });

  it('#9 my addresses only', async () => {
    const res = await api()
      .get('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`);

    const mine = await h.prisma.userAddress.count({
      where: { userId: customerAId },
    });

    record({
      section: SECTION,
      no: 9,
      name: 'عرض عناويني',
      expected: `200 with exactly ${mine} addresses`,
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'}`,
      ok: res.status === 200 && Array.isArray(res.body) && res.body.length === mine,
    });
    expect.soft(res.status).toBe(200);
    expect.soft(res.body?.length).toBe(mine);
  });

  it('#10 Customer A cannot read Customer B addresses', async () => {
    const created = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerBToken}`)
      .send({ ...baseAddress, zoneId: activeZoneId });

    customerBAddressId = created.body?.id;

    const res = await api()
      .get('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`);

    const leaked =
      Array.isArray(res.body) &&
      res.body.some((a: any) => a.id === customerBAddressId);

    record({
      section: SECTION,
      no: 10,
      name: 'عرض عناوين Customer B بحساب Customer A',
      expected: 'B address never returned to A',
      actual: `${res.status} leaked=${leaked}`,
      ok: res.status === 200 && !leaked,
    });
    expect.soft(leaked).toBe(false);
  });

  it('#11 Customer A cannot modify Customer B address', async () => {
    const res = await api()
      .patch(`/delivery/addresses/${customerBAddressId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ street: 'Taken Over' });

    const after = await h.prisma.userAddress.findUnique({
      where: { id: customerBAddressId },
    });

    record({
      section: SECTION,
      no: 11,
      name: 'محاولة تعديل عنوان Customer B',
      expected: '404 or 403 and no change',
      actual: `${res.status} street=${after?.street}`,
      ok:
        (res.status === 404 || res.status === 403) &&
        after?.street !== 'Taken Over',
    });
    expect.soft([403, 404]).toContain(res.status);
  });

  it('#12 invalid latitude/longitude', async () => {
    const badLat = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ ...baseAddress, zoneId: activeZoneId, latitude: 123 });

    const badLon = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ ...baseAddress, zoneId: activeZoneId, longitude: 250 });

    const nonNumeric = await api()
      .post('/delivery/addresses')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({ ...baseAddress, zoneId: activeZoneId, latitude: 'abc' });

    record({
      section: SECTION,
      no: 12,
      name: 'إدخال Latitude/Longitude غير صحيحة',
      expected: '400 on all three',
      actual: `lat=${badLat.status}, lon=${badLon.status}, text=${nonNumeric.status}`,
      ok:
        badLat.status === 400 &&
        badLon.status === 400 &&
        nonNumeric.status === 400,
    });
    expect.soft(badLat.status).toBe(400);
    expect.soft(badLon.status).toBe(400);
    expect.soft(nonNumeric.status).toBe(400);
  });
});
