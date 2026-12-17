/**
 * §17 Branch Scope and Security (plan cases 1-15).
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness, outbox } from './harness.js';
import {
  buildBase,
  failedReturnedTrip,
  makeReadyOrder,
  newDriver,
  Base,
} from './fixture.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '17';
const NAME = 'branch-scope-security';

let h: Harness;
let base: Base;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();
  base = await buildBase(h);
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

describe('§17 Branch Scope and Security', () => {
  it('#1 employee A receives a return in Branch 2', async () => {
    const f = await failedReturnedTrip(h, base);
    // Move the trip to Branch 2 so the return belongs there.
    await h.prisma.deliveryTrip.update({
      where: { id: f.tripId },
      data: { branchId: base.branch2Id },
    });

    const res = await api()
      .patch(`/delivery/orders/${f.orderId}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);

    record({
      section: SECTION,
      no: 1,
      name: 'Employee A يحاول استلام مرتجع في Branch 2',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#2 employee B inspects a return in Branch 1', async () => {
    const f = await failedReturnedTrip(h, base);
    await api()
      .patch(`/delivery/orders/${f.orderId}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);
    const allocations = await h.prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: f.orderId } },
    });

    const res = await api()
      .patch(`/delivery/orders/${f.orderId}/inspect-return`)
      .set('Authorization', `Bearer ${base.employeeBToken}`)
      .send({
        items: allocations.map((a) => ({
          allocationId: a.id,
          damagedQuantity: 0,
        })),
      });

    record({
      section: SECTION,
      no: 2,
      name: 'Employee B يحاول فحص مرتجع في Branch 1',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#3 driver A starts driver B trip', async () => {
    const driverA = await newDriver(h, base.branch1Id);
    const driverB = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });

    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driverB.user.id,
        orderIds: [order.id],
      });

    const res = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driverA.token}`);

    record({
      section: SECTION,
      no: 3,
      name: 'Driver A يحاول بدء رحلة Driver B',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#4 driver A collects cash for driver B trip', async () => {
    const driverA = await newDriver(h, base.branch1Id);
    const driverB = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });

    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driverB.user.id,
        orderIds: [order.id],
      });

    await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driverB.token}`);

    const orderRow = await h.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    const sent = outbox.otps
      .filter((o) => o.orderNumber === orderRow.orderNumber)
      .pop();
    await api()
      .patch(`/delivery/orders/${order.id}/confirm`)
      .set('Authorization', `Bearer ${driverB.token}`)
      .send({ otp: sent!.otp });

    const res = await api()
      .patch(`/delivery/orders/${order.id}/collect-cash`)
      .set('Authorization', `Bearer ${driverA.token}`);

    record({
      section: SECTION,
      no: 4,
      name: 'Driver A يحاول تحصيل Cash لرحلة Driver B',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#5 driver A completes driver B trip', async () => {
    const driverA = await newDriver(h, base.branch1Id);
    const driverB = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });

    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driverB.user.id,
        orderIds: [order.id],
      });

    await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driverB.token}`);
    const orderRow = await h.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    const sent = outbox.otps
      .filter((o) => o.orderNumber === orderRow.orderNumber)
      .pop();
    await api()
      .patch(`/delivery/orders/${order.id}/confirm`)
      .set('Authorization', `Bearer ${driverB.token}`)
      .send({ otp: sent!.otp });
    await api()
      .patch(`/delivery/orders/${order.id}/collect-cash`)
      .set('Authorization', `Bearer ${driverB.token}`);
    await api()
      .patch(`/delivery/trips/${created.body.id}/return`)
      .set('Authorization', `Bearer ${driverB.token}`);

    const res = await api()
      .patch(`/delivery/trips/${created.body.id}/complete`)
      .set('Authorization', `Bearer ${driverA.token}`);

    record({
      section: SECTION,
      no: 5,
      name: 'Driver A يحاول إكمال رحلة Driver B',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#6 customer A reads customer B order', async () => {
    const orderB = await makeReadyOrder(h, {
      base,
      userId: base.customerBId,
    });

    const asCustomer = await api()
      .get(`/orders/${orderB.id}`)
      .set('Authorization', `Bearer ${base.customerAToken}`);

    const asOtherBranchEmployee = await api()
      .get(`/orders/${orderB.id}`)
      .set('Authorization', `Bearer ${base.employeeBToken}`);

    record({
      section: SECTION,
      no: 6,
      name: 'Customer A يحاول قراءة طلب Customer B',
      expected: 'rejected (customer 403, other-branch employee 404)',
      actual: `customer=${asCustomer.status}, branch-2 employee=${asOtherBranchEmployee.status}`,
      ok:
        asCustomer.status === 403 &&
        [403, 404].includes(asOtherBranchEmployee.status),
    });
    expect.soft(asCustomer.status).toBe(403);
  });

  it('#7 customer A edits customer B address', async () => {
    const res = await api()
      .patch(`/delivery/addresses/${base.addressBId}`)
      .set('Authorization', `Bearer ${base.customerAToken}`)
      .send({ street: 'Hijacked' });

    record({
      section: SECTION,
      no: 7,
      name: 'Customer A يحاول تعديل عنوان Customer B',
      expected: '404 or 403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 404 || res.status === 403,
    });
    expect.soft([403, 404]).toContain(res.status);
  });

  it('#8 unauthenticated request to a protected endpoint', async () => {
    const addresses = await api().get('/delivery/addresses');
    const trip = await api().patch('/delivery/trips/1/start');

    record({
      section: SECTION,
      no: 8,
      name: 'مستخدم غير مسجل يحاول أي Endpoint محمي',
      expected: '401 on both',
      actual: `addresses=${addresses.status}, trip start=${trip.status}`,
      ok: addresses.status === 401 && trip.status === 401,
    });
    expect.soft(addresses.status).toBe(401);
  });

  it('#9 invalid token', async () => {
    const res = await api()
      .get('/delivery/addresses')
      .set('Authorization', 'Bearer not-a-real-token');

    record({
      section: SECTION,
      no: 9,
      name: 'Token غير صالح',
      expected: '401',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 401,
    });
    expect.soft(res.status).toBe(401);
  });

  it('#10 inactive role', async () => {
    const role = await h.prisma.role.findUniqueOrThrow({
      where: { name: 'CUSTOMER' },
    });
    await h.prisma.role.update({
      where: { id: role.id },
      data: { isActive: false },
    });

    let status = 0;
    try {
      const res = await api()
        .get('/delivery/addresses')
        .set('Authorization', `Bearer ${base.customerAToken}`);
      status = res.status;
    } finally {
      await h.prisma.role.update({
        where: { id: role.id },
        data: { isActive: true },
      });
    }

    record({
      section: SECTION,
      no: 10,
      name: 'Role غير نشط',
      expected: '403 (or 401 if the JWT layer rejects it)',
      actual: `${status}`,
      ok: status === 403,
    });
    expect.soft(status).toBe(403);
  });

  it('#11 inactive user', async () => {
    const user = await h.createUser({
      name: 'Inactive User',
      email: `inactive-${Date.now()}@test.local`,
      phone: `+2010555${Math.floor(100000 + Math.random() * 899999)}`,
      role: 'CUSTOMER',
      isActive: false,
    });
    const token = await h.tokenFor(user.id);

    const res = await api()
      .get('/delivery/addresses')
      .set('Authorization', `Bearer ${token}`);

    record({
      section: SECTION,
      no: 11,
      name: 'User غير نشط',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#12 inactive job title blocks driver operations', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

    const title = await h.prisma.jobTitle.findUniqueOrThrow({
      where: { name: 'DELIVERY_AGENT' },
    });
    await h.prisma.jobTitle.update({
      where: { id: title.id },
      data: { isActive: false },
    });

    let status = 0;
    try {
      const res = await api()
        .patch(`/delivery/trips/${created.body.id}/start`)
        .set('Authorization', `Bearer ${driver.token}`);
      status = res.status;
    } finally {
      await h.prisma.jobTitle.update({
        where: { id: title.id },
        data: { isActive: true },
      });
    }

    record({
      section: SECTION,
      no: 12,
      name: 'Job Title غير نشط',
      expected: '403',
      actual: `${status}`,
      ok: status === 403,
    });
    expect.soft(status).toBe(403);
  });

  it('#13 ended branch assignment', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

    await h.prisma.userBranch.updateMany({
      where: { userId: driver.user.id },
      data: { endedAt: new Date() },
    });

    const res = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    record({
      section: SECTION,
      no: 13,
      name: 'Assignment منتهية',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#14 assignment not on duty', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

    await h.prisma.userBranch.updateMany({
      where: { userId: driver.user.id },
      data: { isOnDuty: false },
    });

    const res = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    record({
      section: SECTION,
      no: 14,
      name: 'Assignment ليست On Duty',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#15 tampering with an id in the URL', async () => {
    const f = await failedReturnedTrip(h, base);
    const otherOrder = await makeReadyOrder(h, {
      base,
      userId: base.customerBId,
    });

    // Employee A aims the return endpoints at an order from Branch 2.
    const otherBranchOrder = await makeReadyOrder(h, {
      base,
      branchId: base.branch2Id,
      userId: base.customerBId,
    });

    const receive = await api()
      .patch(`/delivery/orders/${otherBranchOrder.id}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);

    const inspect = await api()
      .patch(`/delivery/orders/${otherBranchOrder.id}/inspect-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`)
      .send({ items: [{ allocationId: 1, damagedQuantity: 0 }] });

    const addressOfOther = await api()
      .patch(`/delivery/addresses/${base.addressBId}`)
      .set('Authorization', `Bearer ${base.customerAToken}`)
      .send({ label: 'WORK' });

    record({
      section: SECTION,
      no: 15,
      name: 'تعديل ID في URL للوصول لبيانات فرع آخر',
      expected: 'all rejected',
      actual: `receive=${receive.status}, inspect=${inspect.status}, address=${addressOfOther.status}, ownFailedOrder=${f.orderId}, unrelated=${otherOrder.id}`,
      ok:
        receive.status >= 400 &&
        inspect.status >= 400 &&
        addressOfOther.status >= 400,
    });
    expect.soft(receive.status).toBeGreaterThanOrEqual(400);
  });
});
