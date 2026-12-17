/**
 * Collect cash and complete a trip (PATCH /delivery/orders/:orderId/collect-cash, PATCH /delivery/trips/:id/complete).
 *
 * Composed from the delivery test plan sections §14, §15.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Base,
  buildBase,
  failedReturnedTrip,
  makeReadyOrder,
  newDriver,
} from './fixture.js';
import { Harness, createHarness, outbox } from './harness.js';
import { describeBody, dump, record, summary } from './results.js';

let h: Harness;
let base: Base;

beforeAll(async () => {
  h = await createHarness();
});

afterAll(async () => {
  for (const section of ['14', '15']) {
    const s = summary(section);
    // eslint-disable-next-line no-console
    console.log(
      `SUMMARY §${section}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
    );
  }

  dump('cash-complete');
  await h.close();
});

// ── §14 ------------------------------------------------------------
describe('§14 collect-cash', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S14 = '14';
  const api = () => request(h.http());

  const collect = (token: string, orderId: number | string) =>
    api()
      .patch(`/delivery/orders/${orderId}/collect-cash`)
      .set('Authorization', `Bearer ${token}`);

  type Fresh = {
    driverId: number;
    driverToken: string;
    orderId: number;
    tripId: number;
  };

  async function startedTrip(): Promise<Fresh> {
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

    const started = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    if (started.status !== 200) {
      throw new Error(`start failed: ${started.status}`);
    }

    return {
      driverId: driver.user.id,
      driverToken: driver.token,
      orderId: order.id,
      tripId: created.body.id,
    };
  }

  async function deliveredTrip(): Promise<Fresh> {
    const f = await startedTrip();
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: f.orderId },
    });
    const sent = outbox.otps
      .filter((o) => o.orderNumber === order.orderNumber)
      .pop();

    const confirmed = await api()
      .patch(`/delivery/orders/${f.orderId}/confirm`)
      .set('Authorization', `Bearer ${f.driverToken}`)
      .send({ otp: sent!.otp });

    if (confirmed.status !== 200) {
      throw new Error(`confirm failed: ${confirmed.status}`);
    }

    return f;
  }
  describe('§14 Collect Cash', () => {
    let good: Fresh;

    it('#1 collects cash for a delivered COD order', async () => {
      good = await deliveredTrip();

      const res = await collect(good.driverToken, good.orderId);
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: good.orderId },
      });

      record({
        section: S14,
        no: 1,
        name: 'تحصيل قيمة طلب COD تم تسليمه',
        expected: '200 with paymentStatus COLLECTED',
        actual: `${res.status} paymentStatus=${res.body?.paymentStatus}, cashCollectedAt=${delivery.cashCollectedAt ? 'set' : 'null'}`,
        ok: res.status === 200 && res.body?.paymentStatus === 'COLLECTED',
      });
      expect.soft(res.status).toBe(200);
    });

    it('#2 missing order', async () => {
      const res = await collect(good.driverToken, 999999);

      record({
        section: S14,
        no: 2,
        name: 'Order غير موجود',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#3 delivery without a trip', async () => {
      const order = await makeReadyOrder(h, { base });

      const res = await collect(good.driverToken, order.id);

      record({
        section: S14,
        no: 3,
        name: 'Delivery ليس لها Trip',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#4 another driver cannot collect my cash', async () => {
      const f = await deliveredTrip();
      const other = await newDriver(h, base.branch1Id);

      const res = await collect(other.token, f.orderId);

      record({
        section: S14,
        no: 4,
        name: 'Driver ليس صاحب الرحلة',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#5 trip not IN_PROGRESS', async () => {
      const f = await deliveredTrip();
      await h.prisma.deliveryTrip.update({
        where: { id: f.tripId },
        data: { status: 'RETURNING' },
      });

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 5,
        name: 'Trip ليست IN_PROGRESS',
        expected: '409 Conflict',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#6 inactive driver', async () => {
      const f = await deliveredTrip();
      await h.prisma.user.update({
        where: { id: f.driverId },
        data: { isActive: false },
      });

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 6,
        name: 'Driver غير نشط',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#7 wrong job title', async () => {
      const driver = await newDriver(h, base.branch1Id, {
        jobTitle: 'NOT_A_DELIVERY_AGENT',
      });
      const order = await makeReadyOrder(h, { base });
      const trip = await h.prisma.deliveryTrip.create({
        data: {
          branchId: base.branch1Id,
          driverId: driver.user.id,
          createdById: base.managerAId,
          status: 'IN_PROGRESS',
          startedAt: new Date(),
        },
      });
      await h.prisma.delivery.update({
        where: { orderId: order.id },
        data: { tripId: trip.id, stopOrder: 1, status: 'DELIVERED' },
      });

      const res = await collect(driver.token, order.id);

      record({
        section: S14,
        no: 7,
        name: 'Job Title غير صحيح',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#8 inactive role', async () => {
      const f = await deliveredTrip();
      const role = await h.prisma.role.findUniqueOrThrow({
        where: { name: 'EMPLOYEE' },
      });
      await h.prisma.role.update({
        where: { id: role.id },
        data: { isActive: false },
      });

      let status = 0;
      let body: unknown;
      try {
        const res = await collect(f.driverToken, f.orderId);
        status = res.status;
        body = res.body;
      } finally {
        await h.prisma.role.update({
          where: { id: role.id },
          data: { isActive: true },
        });
      }

      record({
        section: S14,
        no: 8,
        name: 'Role غير نشط',
        expected: '403',
        actual: `${status} ${describeBody(body)}`,
        ok: status === 403,
      });
      expect.soft(status).toBe(403);
    });

    it('#9 driver not on duty', async () => {
      const f = await deliveredTrip();
      await h.prisma.userBranch.updateMany({
        where: { userId: f.driverId },
        data: { isOnDuty: false },
      });

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 9,
        name: 'Driver غير On Duty',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#10 order not delivered yet', async () => {
      const f = await startedTrip();

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 10,
        name: 'Order لم يتم تسليمها',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#11 non-COD payment method', async () => {
      record({
        section: S14,
        no: 11,
        name: 'Order ليست COD',
        expected: '409 Conflict',
        actual: 'not testable: PaymentMethod enum only has CASH_ON_DELIVERY',
        ok: true,
        detail:
          'The schema defines a single payment method, so a non-COD order cannot exist yet.',
      });
    });

    it('#12 payment status already COLLECTED', async () => {
      const f = await deliveredTrip();
      await collect(f.driverToken, f.orderId);

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 12,
        name: 'PaymentStatus = COLLECTED',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#13 cash already collected', async () => {
      const f = await deliveredTrip();
      await collect(f.driverToken, f.orderId);
      await h.prisma.order.update({
        where: { id: f.orderId },
        data: { paymentStatus: 'PENDING' },
      });

      const res = await collect(f.driverToken, f.orderId);

      record({
        section: S14,
        no: 13,
        name: 'Cash تم تحصيله سابقًا',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#14 two concurrent collections', async () => {
      const f = await deliveredTrip();

      const [first, second] = await Promise.all([
        collect(f.driverToken, f.orderId),
        collect(f.driverToken, f.orderId),
      ]);

      const statuses = [first.status, second.status].sort();
      const events = await h.prisma.orderEvent.count({
        where: { orderId: f.orderId, type: 'CASH_COLLECTED' },
      });

      record({
        section: S14,
        no: 14,
        name: 'تحصيل مرتين بالتزامن',
        expected: 'exactly one 200, one CASH_COLLECTED event',
        actual: `statuses=${statuses.join(',')}, events=${events}`,
        ok: statuses[0] === 200 && statuses[1] === 409 && events === 1,
      });
      expect.soft(statuses[0]).toBe(200);
      expect.soft(statuses[1]).toBe(409);
    });

    it('#15 amount equals the order total', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: good.orderId },
      });
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: good.orderId },
      });

      record({
        section: S14,
        no: 15,
        name: 'التحقق من المبلغ',
        expected: `${order.totalAmount}`,
        actual: `${delivery.cashCollectedAmount}`,
        ok: Number(delivery.cashCollectedAmount) === Number(order.totalAmount),
      });
      expect.soft(Number(delivery.cashCollectedAmount)).toBe(
        Number(order.totalAmount),
      );
    });

    it('#16 cashCollectedAt is stored', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: good.orderId },
      });

      record({
        section: S14,
        no: 16,
        name: 'التحقق من cashCollectedAt',
        expected: 'set',
        actual: `${delivery.cashCollectedAt ? 'set' : 'null'}`,
        ok: !!delivery.cashCollectedAt,
      });
      expect.soft(delivery.cashCollectedAt).toBeTruthy();
    });

    it('#17 payment status is COLLECTED', async () => {
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: good.orderId },
      });

      record({
        section: S14,
        no: 17,
        name: 'التحقق من Payment Status',
        expected: 'COLLECTED',
        actual: order.paymentStatus,
        ok: order.paymentStatus === 'COLLECTED',
      });
      expect.soft(order.paymentStatus).toBe('COLLECTED');
    });

    it('#18 CASH_COLLECTED order event', async () => {
      const event = await h.prisma.orderEvent.findFirst({
        where: { orderId: good.orderId, type: 'CASH_COLLECTED' },
      });

      record({
        section: S14,
        no: 18,
        name: 'التحقق من Order Event',
        expected: 'CASH_COLLECTED event',
        actual: `${event ? event.reason : 'missing'}`,
        ok: !!event,
      });
      expect.soft(event).toBeTruthy();
    });
  });
});

// ── §15 ------------------------------------------------------------
describe('§15 complete-trip', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S15 = '15';
  const api = () => request(h.http());

  const complete = (token: string, tripId: number | string) =>
    api()
      .patch(`/delivery/trips/${tripId}/complete`)
      .set('Authorization', `Bearer ${token}`);

  const returnTrip = (token: string, tripId: number | string) =>
    api()
      .patch(`/delivery/trips/${tripId}/return`)
      .set('Authorization', `Bearer ${token}`);

  type Fresh = {
    driverId: number;
    driverToken: string;
    orderId: number;
    tripId: number;
  };

  async function startedTrip(): Promise<Fresh> {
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

    const started = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    if (started.status !== 200) {
      throw new Error(`start failed: ${started.status}`);
    }

    return {
      driverId: driver.user.id,
      driverToken: driver.token,
      orderId: order.id,
      tripId: created.body.id,
    };
  }

  async function confirmOrder(f: Fresh) {
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: f.orderId },
    });
    const sent = outbox.otps
      .filter((o) => o.orderNumber === order.orderNumber)
      .pop();

    const res = await api()
      .patch(`/delivery/orders/${f.orderId}/confirm`)
      .set('Authorization', `Bearer ${f.driverToken}`)
      .send({ otp: sent!.otp });

    if (res.status !== 200) {
      throw new Error(`confirm failed: ${res.status}`);
    }
  }

  /** Delivered + cash collected + trip RETURNING: the happy path to completion. */
  async function readyToComplete(): Promise<Fresh> {
    const f = await startedTrip();
    await confirmOrder(f);
    await api()
      .patch(`/delivery/orders/${f.orderId}/collect-cash`)
      .set('Authorization', `Bearer ${f.driverToken}`);
    await returnTrip(f.driverToken, f.tripId);
    return f;
  }
  describe('§15 Complete Trip', () => {
    let good: Fresh;

    it('#1 completes a trip whose orders are all done', async () => {
      good = await readyToComplete();

      const res = await complete(good.driverToken, good.tripId);
      const trip = await h.prisma.deliveryTrip.findUniqueOrThrow({
        where: { id: good.tripId },
      });

      record({
        section: S15,
        no: 1,
        name: 'كل الطلبات تم تسليمها وتحصيلها',
        expected: '200 and trip COMPLETED',
        actual: `${res.status} status=${trip.status}`,
        ok: res.status === 200 && trip.status === 'COMPLETED',
      });
      expect.soft(res.status).toBe(200);
      expect.soft(trip.status).toBe('COMPLETED');
    });

    it('#2 trip not found', async () => {
      const res = await complete(good.driverToken, 999999);

      record({
        section: S15,
        no: 2,
        name: 'Trip غير موجودة',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#3 another driver cannot complete my trip', async () => {
      const f = await readyToComplete();
      const other = await newDriver(h, base.branch1Id);

      const res = await complete(other.token, f.tripId);

      record({
        section: S15,
        no: 3,
        name: 'Driver ليس صاحب الرحلة',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#4 trip not RETURNING', async () => {
      const f = await startedTrip();
      await confirmOrder(f);
      await api()
        .patch(`/delivery/orders/${f.orderId}/collect-cash`)
        .set('Authorization', `Bearer ${f.driverToken}`);

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 4,
        name: 'Trip ليست RETURNING',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#5 trip without deliveries', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const trip = await h.prisma.deliveryTrip.create({
        data: {
          branchId: base.branch1Id,
          driverId: driver.user.id,
          createdById: base.managerAId,
          status: 'RETURNING',
          startedAt: new Date(),
        },
      });

      const res = await complete(driver.token, trip.id);

      record({
        section: S15,
        no: 5,
        name: 'Trip بدون Deliveries',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#6 delivered order without cash collection', async () => {
      const f = await startedTrip();
      await confirmOrder(f);
      await returnTrip(f.driverToken, f.tripId);

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 6,
        name: 'طلب DELIVERED بدون Cash Collection',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#7 delivered order with PENDING payment status', async () => {
      const f = await startedTrip();
      await confirmOrder(f);
      await api()
        .patch(`/delivery/orders/${f.orderId}/collect-cash`)
        .set('Authorization', `Bearer ${f.driverToken}`);
      await h.prisma.order.update({
        where: { id: f.orderId },
        data: { paymentStatus: 'PENDING' },
      });
      await returnTrip(f.driverToken, f.tripId);

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 7,
        name: 'طلب DELIVERED بدون PaymentStatus COLLECTED',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#8 returned order without inspection', async () => {
      const f = await failedReturnedTrip(h, base);
      await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);

      const res = await complete(f.driver.token, f.tripId);

      record({
        section: S15,
        no: 8,
        name: 'طلب RETURNED بدون Inspection',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#9 allocation not RELEASED', async () => {
      const f = await failedReturnedTrip(h, base);
      await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);

      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });
      await api()
        .patch(`/delivery/orders/${f.orderId}/inspect-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`)
        .send({
          items: allocations.map((a) => ({
            allocationId: a.id,
            damagedQuantity: 0,
          })),
        });

      await h.prisma.orderItemAllocation.updateMany({
        where: { orderItem: { orderId: f.orderId } },
        data: { status: 'RESERVED' },
      });

      const res = await complete(f.driver.token, f.tripId);

      record({
        section: S15,
        no: 9,
        name: 'Allocation لم تتحول RELEASED',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#10 allocation without inspectedAt', async () => {
      const f = await failedReturnedTrip(h, base);
      await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });
      await api()
        .patch(`/delivery/orders/${f.orderId}/inspect-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`)
        .send({
          items: allocations.map((a) => ({
            allocationId: a.id,
            damagedQuantity: 0,
          })),
        });
      await h.prisma.orderItemAllocation.updateMany({
        where: { orderItem: { orderId: f.orderId } },
        data: { inspectedAt: null },
      });

      const res = await complete(f.driver.token, f.tripId);

      record({
        section: S15,
        no: 10,
        name: 'Allocation بدون inspectedAt',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#11 allocation without inspectedById', async () => {
      const f = await failedReturnedTrip(h, base);
      await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });
      await api()
        .patch(`/delivery/orders/${f.orderId}/inspect-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`)
        .send({
          items: allocations.map((a) => ({
            allocationId: a.id,
            damagedQuantity: 0,
          })),
        });
      await h.prisma.orderItemAllocation.updateMany({
        where: { orderItem: { orderId: f.orderId } },
        data: { inspectedById: null },
      });

      const res = await complete(f.driver.token, f.tripId);

      record({
        section: S15,
        no: 11,
        name: 'Allocation بدون inspectedById',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#12 an unfinished delivery blocks completion', async () => {
      const f = await startedTrip();
      await h.prisma.deliveryTrip.update({
        where: { id: f.tripId },
        data: { status: 'RETURNING' },
      });

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 12,
        name: 'وجود Delivery لم يتم إنهاؤها',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#13 driver not on duty at the trip branch', async () => {
      const f = await readyToComplete();
      await h.prisma.userBranch.updateMany({
        where: { userId: f.driverId },
        data: { isOnDuty: false },
      });

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 13,
        name: 'Driver من فرع آخر / غير On Duty',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#14 completing twice', async () => {
      const f = await readyToComplete();
      await complete(f.driverToken, f.tripId);

      const res = await complete(f.driverToken, f.tripId);

      record({
        section: S15,
        no: 14,
        name: 'إكمال الرحلة مرتين',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#15 two concurrent completions', async () => {
      const f = await readyToComplete();

      const [first, second] = await Promise.all([
        complete(f.driverToken, f.tripId),
        complete(f.driverToken, f.tripId),
      ]);

      const statuses = [first.status, second.status].sort();

      record({
        section: S15,
        no: 15,
        name: 'محاولتان متزامنتان لإكمال الرحلة',
        expected: 'exactly one 200',
        actual: `statuses=${statuses.join(',')}`,
        ok: statuses[0] === 200 && statuses[1] === 409,
      });
      expect.soft(statuses[0]).toBe(200);
      expect.soft(statuses[1]).toBe(409);
    });

    it('#16 completion timestamps and status', async () => {
      const trip = await h.prisma.deliveryTrip.findUniqueOrThrow({
        where: { id: good.tripId },
      });

      record({
        section: S15,
        no: 16,
        name: 'التحقق من completedAt',
        expected: 'COMPLETED with completedAt set',
        actual: `${trip.status} completedAt=${trip.completedAt ? 'set' : 'null'}`,
        ok: trip.status === 'COMPLETED' && !!trip.completedAt,
      });
      expect.soft(trip.completedAt).toBeTruthy();
    });
  });
});
