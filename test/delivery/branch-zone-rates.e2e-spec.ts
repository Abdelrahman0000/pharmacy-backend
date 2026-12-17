/**
 * §5 Branch Zone Rates (plan cases 1-10) + unauthorized-role check.
 * Endpoints: /delivery/branch-zone-rates (GET, POST), /delivery/branch-zone-rates/:id (PATCH)
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness } from './harness.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '5';
const NAME = 'branch-zone-rates';

let h: Harness;
let ownerToken: string;
let managerToken: string;
let employeeToken: string;
let branchOneId: number;
let branchTwoId: number;
let zoneOneId: number;
let zoneTwoId: number;
let inactiveZoneId: number;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();

  // The plan puts branch zone rates under Admin. In the real permission
  // matrix MANAGE_BRANCHES belongs to MULTI_BRANCH_MANAGER and COMPANY_OWNER.
  const owner = await h.createUser({
    name: 'Owner',
    email: 'owner@test.local',
    phone: '+201000000200',
    role: 'COMPANY_OWNER',
  });
  const manager = await h.createUser({
    name: 'Manager A',
    email: 'manager-a@test.local',
    phone: '+201000000201',
    role: 'BRANCH_MANAGER',
  });
  const employee = await h.createUser({
    name: 'Employee A',
    email: 'employee-a@test.local',
    phone: '+201000000202',
    role: 'EMPLOYEE',
  });

  ownerToken = await h.tokenFor(owner.id);
  managerToken = await h.tokenFor(manager.id);
  employeeToken = await h.tokenFor(employee.id);

  const b1 = await h.createBranch({ name: 'Branch 1' });
  const b2 = await h.createBranch({ name: 'Branch 2' });
  branchOneId = b1.id;
  branchTwoId = b2.id;

  const z1 = await h.createZone({
    governorate: 'Menoufia',
    city: 'Shebin',
    name: 'Zone 1',
  });
  const z2 = await h.createZone({
    governorate: 'Cairo',
    city: 'Nasr City',
    name: 'Zone 2',
  });
  const z3 = await h.createZone({
    governorate: 'Cairo',
    city: 'Maadi',
    name: 'Zone 3 Inactive',
    isActive: false,
  });

  zoneOneId = z1.id;
  zoneTwoId = z2.id;
  inactiveZoneId = z3.id;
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

describe('§5 Branch Zone Rates', () => {
  let rateId: number;

  it('#1 create a branch zone rate', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchOneId,
        zoneId: zoneOneId,
        service: 'STANDARD',
        fee: 25,
        minMinutes: 30,
        maxMinutes: 60,
      });

    rateId = res.body?.id;

    record({
      section: SECTION,
      no: 1,
      name: 'إنشاء سعر توصيل لفرع ومنطقة',
      expected: '201 created',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 201 && !!rateId,
    });
    expect.soft(res.status).toBe(201);
  });

  it('#2 duplicate rate is rejected', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchOneId,
        zoneId: zoneOneId,
        service: 'STANDARD',
        fee: 30,
      });

    record({
      section: SECTION,
      no: 2,
      name: 'إنشاء سعر مكرر',
      expected: '409 Conflict',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#3 missing branch', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: 999999,
        zoneId: zoneOneId,
        service: 'EXPRESS',
        fee: 40,
      });

    record({
      section: SECTION,
      no: 3,
      name: 'فرع غير موجود',
      expected: '404',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404,
    });
    expect.soft(res.status).toBe(404);
  });

  it('#4 missing zone', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchOneId,
        zoneId: 999999,
        service: 'EXPRESS',
        fee: 40,
      });

    record({
      section: SECTION,
      no: 4,
      name: 'Zone غير موجودة',
      expected: '404',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404,
    });
    expect.soft(res.status).toBe(404);
  });

  it('#5 inactive zone', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchOneId,
        zoneId: inactiveZoneId,
        service: 'STANDARD',
        fee: 20,
      });

    record({
      section: SECTION,
      no: 5,
      name: 'Zone غير نشطة',
      expected: '400 rejected',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 400,
    });
    expect.soft(res.status).toBe(400);
  });

  it('#6 negative fee', async () => {
    const res = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchTwoId,
        zoneId: zoneTwoId,
        service: 'STANDARD',
        fee: -5,
      });

    record({
      section: SECTION,
      no: 6,
      name: 'سعر سالب',
      expected: '400 validation error',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 400,
    });
    expect.soft(res.status).toBe(400);
  });

  it('#7 update the rate', async () => {
    const res = await api()
      .patch(`/delivery/branch-zone-rates/${rateId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ fee: 35 });

    record({
      section: SECTION,
      no: 7,
      name: 'تعديل السعر',
      expected: '200 fee=35',
      actual: `${res.status} fee=${res.body?.fee}`,
      ok: res.status === 200 && Number(res.body?.fee) === 35,
    });
    expect.soft(res.status).toBe(200);
    expect.soft(Number(res.body?.fee)).toBe(35);
  });

  it('#8 deactivate the rate', async () => {
    const res = await api()
      .patch(`/delivery/branch-zone-rates/${rateId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ isActive: false });

    record({
      section: SECTION,
      no: 8,
      name: 'تعطيل السعر',
      expected: '200 isActive=false',
      actual: `${res.status} isActive=${res.body?.isActive}`,
      ok: res.status === 200 && res.body?.isActive === false,
    });
    expect.soft(res.body?.isActive).toBe(false);
  });

  it('#9 list rates of one branch only', async () => {
    await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        branchId: branchTwoId,
        zoneId: zoneTwoId,
        service: 'STANDARD',
        fee: 50,
        minMinutes: 45,
        maxMinutes: 90,
      });

    const res = await api()
      .get(`/delivery/branch-zone-rates?branchId=${branchOneId}`)
      .set('Authorization', `Bearer ${ownerToken}`);

    const onlyBranch =
      Array.isArray(res.body) &&
      res.body.length > 0 &&
      res.body.every((r: any) => r.branchId === branchOneId);

    record({
      section: SECTION,
      no: 9,
      name: 'عرض أسعار فرع محدد',
      expected: 'only Branch 1 rates',
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'} onlyBranch=${onlyBranch}`,
      ok: res.status === 200 && onlyBranch,
    });
    expect.soft(onlyBranch).toBe(true);
  });

  it('#10 search by zone', async () => {
    const res = await api()
      .get(`/delivery/branch-zone-rates?zoneId=${zoneTwoId}`)
      .set('Authorization', `Bearer ${ownerToken}`);

    const onlyZone =
      Array.isArray(res.body) &&
      res.body.length > 0 &&
      res.body.every((r: any) => r.zoneId === zoneTwoId);

    record({
      section: SECTION,
      no: 10,
      name: 'البحث بالمنطقة',
      expected: 'only Zone 2 rates',
      actual: `${res.status} count=${Array.isArray(res.body) ? res.body.length : 'n/a'} onlyZone=${onlyZone}`,
      ok: res.status === 200 && onlyZone,
    });
    expect.soft(onlyZone).toBe(true);
  });

  it('#11 role without MANAGE_BRANCHES is rejected', async () => {
    const create = await api()
      .post('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${employeeToken}`)
      .send({
        branchId: branchOneId,
        zoneId: zoneTwoId,
        service: 'EXPRESS',
        fee: 60,
      });

    const update = await api()
      .patch(`/delivery/branch-zone-rates/${rateId}`)
      .set('Authorization', `Bearer ${employeeToken}`)
      .send({ fee: 99 });

    const read = await api()
      .get('/delivery/branch-zone-rates')
      .set('Authorization', `Bearer ${employeeToken}`);

    record({
      section: SECTION,
      no: 11,
      name: 'دور بدون MANAGE_BRANCHES',
      expected: '403 on create and update',
      actual: `create=${create.status}, update=${update.status}, read=${read.status}`,
      ok: create.status === 403 && update.status === 403,
    });
    expect.soft(create.status).toBe(403);
    expect.soft(update.status).toBe(403);
  });
});
