/**
 * §6 Branch Recommendations (plan cases 1-7).
 * Endpoint: POST /delivery/branches/recommendations
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness } from './harness.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '6';
const NAME = 'branch-recommendations';

let h: Harness;
let customerToken: string;
let customerId: number;
let addressId: number;
let inactiveZoneAddressId: number;
let productAId: number;
let productBId: number;
let branchFastId: number;
let branchSlowId: number;
let branchInactiveId: number;
let branchOtherZoneId: number;
let branchNoRateId: number;
let zoneId: number;
let otherZoneId: number;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();

  const customer = await h.createUser({
    name: 'Customer A',
    email: 'cust-a@test.local',
    phone: '+201000000301',
    role: 'CUSTOMER',
  });
  customerId = customer.id;
  customerToken = await h.tokenFor(customer.id);

  const zone = await h.createZone({
    governorate: 'Menoufia',
    city: 'Shebin',
    name: 'Zone Served',
  });
  const otherZone = await h.createZone({
    governorate: 'Cairo',
    city: 'Nasr City',
    name: 'Zone Other',
  });
  const inactiveZone = await h.createZone({
    governorate: 'Cairo',
    city: 'Maadi',
    name: 'Zone Inactive',
    isActive: false,
  });
  zoneId = zone.id;
  otherZoneId = otherZone.id;

  const address = await h.prisma.userAddress.create({
    data: {
      userId: customer.id,
      zoneId: zone.id,
      label: 'HOME',
      street: 'Test',
      buildingNumber: '1',
      latitude: 30.5,
      longitude: 31.0,
      isPrimary: true,
    },
  });
  addressId = address.id;

  const inactiveAddress = await h.prisma.userAddress.create({
    data: {
      userId: customer.id,
      zoneId: inactiveZone.id,
      label: 'WORK',
      street: 'Inactive Zone Street',
      buildingNumber: '2',
      latitude: 30.1,
      longitude: 31.2,
    },
  });
  inactiveZoneAddressId = inactiveAddress.id;

  const fast = await h.createBranch({ name: 'Branch Fast' });
  const slow = await h.createBranch({ name: 'Branch Slow' });
  const inactive = await h.createBranch({
    name: 'Branch Inactive',
    isActive: false,
  });
  const otherZoneBranch = await h.createBranch({ name: 'Branch Other Zone' });
  const noRate = await h.createBranch({ name: 'Branch No Rate' });

  branchFastId = fast.id;
  branchSlowId = slow.id;
  branchInactiveId = inactive.id;
  branchOtherZoneId = otherZoneBranch.id;
  branchNoRateId = noRate.id;

  // Products exist in every branch so stock is never the reason a branch drops.
  const productA = await h.createProduct({
    name: 'Product A',
    branchId: fast.id,
    sellingPrice: 50,
  });
  const productB = await h.createProduct({
    name: 'Product B',
    branchId: fast.id,
    sellingPrice: 80,
  });
  productAId = productA.id;
  productBId = productB.id;

  for (const branchId of [
    slow.id,
    inactive.id,
    otherZoneBranch.id,
    noRate.id,
  ]) {
    await h.prisma.branchProduct.create({
      data: { branchId, productId: productA.id, sellingPrice: 55 },
    });
    await h.prisma.branchProduct.create({
      data: { branchId, productId: productB.id, sellingPrice: 85 },
    });
  }

  for (const branchId of [
    fast.id,
    slow.id,
    inactive.id,
    otherZoneBranch.id,
    noRate.id,
  ]) {
    for (const productId of [productA.id, productB.id]) {
      await h.seedStock({
        branchId,
        productId,
        batchNumber: `B-${branchId}-${productId}`,
        quantity: 100,
      });
    }
  }

  // Rates: fast branch reaches the zone in 45 min, slow branch in 60 min.
  await h.prisma.branchZoneRate.create({
    data: {
      branchId: fast.id,
      zoneId: zone.id,
      service: 'STANDARD',
      fee: 40,
      minMinutes: 20,
      maxMinutes: 45,
    },
  });
  await h.prisma.branchZoneRate.create({
    data: {
      branchId: slow.id,
      zoneId: zone.id,
      service: 'STANDARD',
      fee: 20,
      minMinutes: 30,
      maxMinutes: 60,
    },
  });
  await h.prisma.branchZoneRate.create({
    data: {
      branchId: inactive.id,
      zoneId: zone.id,
      service: 'STANDARD',
      fee: 10,
      minMinutes: 10,
      maxMinutes: 20,
    },
  });
  await h.prisma.branchZoneRate.create({
    data: {
      branchId: otherZoneBranch.id,
      zoneId: otherZone.id,
      service: 'STANDARD',
      fee: 15,
      minMinutes: 10,
      maxMinutes: 30,
    },
  });
  // Branch No Rate intentionally has no BranchZoneRate for this zone.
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

const recommend = (token: string, body: unknown) =>
  api()
    .post('/delivery/branches/recommendations')
    .set('Authorization', `Bearer ${token}`)
    .send(body);

describe('§6 Branch Recommendations', () => {
  it('#1 recommends a branch that serves the address', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 2 }],
    });

    record({
      section: SECTION,
      no: 1,
      name: 'اختيار فرع مناسب للعنوان',
      expected: '200 with a recommendedBranch',
      actual: `${res.status} recommended=${res.body?.recommendedBranch?.branchName ?? 'none'}`,
      ok: res.status === 201 || res.status === 200
        ? !!res.body?.recommendedBranch
        : false,
    });
    expect.soft(res.body?.recommendedBranch).toBeTruthy();
  });

  it('#2 orders branches by the selection rules', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 1 }],
    });

    const first = res.body?.recommendedBranch?.branchName;
    const alternatives = (res.body?.alternatives ?? []).map(
      (b: any) => b.branchName,
    );

    record({
      section: SECTION,
      no: 2,
      name: 'ترتيب الفروع حسب قواعد الاختيار',
      expected: 'Branch Fast first (shortest maxMinutes), Branch Slow second',
      actual: `first=${first}, alternatives=${alternatives.join(',')}`,
      ok: first === 'Branch Fast' && alternatives.includes('Branch Slow'),
    });
    expect.soft(first).toBe('Branch Fast');
  });

  it('#3 inactive branch is excluded', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 1 }],
    });

    const names = [
      res.body?.recommendedBranch?.branchName,
      ...(res.body?.alternatives ?? []).map((b: any) => b.branchName),
    ];

    record({
      section: SECTION,
      no: 3,
      name: 'فرع غير نشط',
      expected: 'Branch Inactive absent',
      actual: `branches=${names.filter(Boolean).join(',')}`,
      ok: !names.includes('Branch Inactive'),
    });
    expect.soft(names).not.toContain('Branch Inactive');
  });

  it('#4 branch that does not serve the zone is excluded', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 1 }],
    });

    const names = [
      res.body?.recommendedBranch?.branchName,
      ...(res.body?.alternatives ?? []).map((b: any) => b.branchName),
    ];

    record({
      section: SECTION,
      no: 4,
      name: 'فرع لا يخدم المنطقة',
      expected: 'Branch Other Zone absent',
      actual: `branches=${names.filter(Boolean).join(',')}`,
      ok: !names.includes('Branch Other Zone'),
    });
    expect.soft(names).not.toContain('Branch Other Zone');
  });

  it('#5 branch without a delivery rate is excluded', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 1 }],
    });

    const names = [
      res.body?.recommendedBranch?.branchName,
      ...(res.body?.alternatives ?? []).map((b: any) => b.branchName),
    ];

    record({
      section: SECTION,
      no: 5,
      name: 'عدم وجود سعر توصيل',
      expected: 'Branch No Rate absent',
      actual: `branches=${names.filter(Boolean).join(',')}`,
      ok: !names.includes('Branch No Rate'),
    });
    expect.soft(names).not.toContain('Branch No Rate');
  });

  it('#6 no suitable branch', async () => {
    const res = await recommend(customerToken, {
      addressId,
      items: [{ productId: productAId, quantity: 100000 }],
    });

    record({
      section: SECTION,
      no: 6,
      name: 'عدم وجود فرع مناسب',
      expected: 'hasAvailableBranch=false, recommendedBranch=null',
      actual: `${res.status} hasAvailableBranch=${res.body?.hasAvailableBranch}, recommended=${res.body?.recommendedBranch}`,
      ok:
        res.body?.hasAvailableBranch === false &&
        res.body?.recommendedBranch === null,
    });
    expect.soft(res.body?.hasAvailableBranch).toBe(false);
  });

  it('#7 address inside an inactive zone', async () => {
    const res = await recommend(customerToken, {
      addressId: inactiveZoneAddressId,
      items: [{ productId: productAId, quantity: 1 }],
    });

    record({
      section: SECTION,
      no: 7,
      name: 'طلب من عنوان في Zone غير نشطة',
      expected: '400 rejected',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 400,
    });
    expect.soft(res.status).toBe(400);
  });

  it('#8 another customer address is not usable', async () => {
    const other = await h.createUser({
      name: 'Customer B',
      email: 'cust-b@test.local',
      phone: '+201000000302',
      role: 'CUSTOMER',
    });
    const otherAddress = await h.prisma.userAddress.create({
      data: {
        userId: other.id,
        zoneId,
        label: 'HOME',
        street: 'Other',
        buildingNumber: '9',
        latitude: 30.4,
        longitude: 31.1,
        isPrimary: true,
      },
    });

    const res = await recommend(customerToken, {
      addressId: otherAddress.id,
      items: [{ productId: productAId, quantity: 1 }],
    });

    record({
      section: SECTION,
      no: 8,
      name: 'عنوان عميل آخر',
      expected: '404',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404,
    });
    expect.soft(res.status).toBe(404);
  });
});
