/**
 * Fail a delivery and run the return-to-branch flow (fail, return, receive-return, inspect-return).
 *
 * Composed from the delivery test plan sections §10, §11, §12, §13.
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
  for (const section of ['10', '11', '12', '13']) {
    const s = summary(section);
    // eslint-disable-next-line no-console
    console.log(
      `SUMMARY §${section}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
    );
  }

  dump('fail-return');
  await h.close();
});

// ── §10 ------------------------------------------------------------
describe('§10 fail-delivery', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S10 = '10';
  const api = () => request(h.http());

  const fail = (token: string, orderId: number | string, body: unknown) =>
    api()
      .patch(`/delivery/orders/${orderId}/fail`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  type Fresh = { driverId: number; driverToken: string; orderId: number; tripId: number };

  async function freshStartedTrip(): Promise<Fresh> {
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
  describe('§10 Fail Delivery', () => {
    let good: Fresh;

    it('#1 marks the delivery as FAILED', async () => {
      good = await freshStartedTrip();

      const res = await fail(good.driverToken, good.orderId, {
        reason: 'CUSTOMER_ABSENT',
        notes: 'Nobody answered the door',
      });

      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: good.orderId },
      });

      record({
        section: S10,
        no: 1,
        name: 'تسجيل فشل التوصيل',
        expected: '200 and delivery FAILED',
        actual: `${res.status} delivery=${delivery.status}`,
        ok: res.status === 200 && delivery.status === 'FAILED',
      });
      expect.soft(res.status).toBe(200);
      expect.soft(delivery.status).toBe('FAILED');
    });

    it('#2 a valid failure reason is accepted', async () => {
      const f = await freshStartedTrip();

      const res = await fail(f.driverToken, f.orderId, {
        reason: 'CUSTOMER_REFUSED',
      });

      record({
        section: S10,
        no: 2,
        name: 'سبب فشل صحيح',
        expected: '200',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 200,
      });
      expect.soft(res.status).toBe(200);
    });

    it('#3 invalid failure reason', async () => {
      const f = await freshStartedTrip();

      const res = await fail(f.driverToken, f.orderId, { reason: 'TRAFFIC_JAM' });

      record({
        section: S10,
        no: 3,
        name: 'سبب فشل غير صالح',
        expected: '400 validation',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400,
      });
      expect.soft(res.status).toBe(400);
    });

    it('#4 another driver cannot fail my delivery', async () => {
      const f = await freshStartedTrip();
      const other = await newDriver(h, base.branch1Id);

      const res = await fail(other.token, f.orderId, {
        reason: 'CUSTOMER_ABSENT',
      });

      record({
        section: S10,
        no: 4,
        name: 'Driver غير صاحب الرحلة',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#5 trip is not active', async () => {
      const f = await freshStartedTrip();
      await h.prisma.deliveryTrip.update({
        where: { id: f.tripId },
        data: { status: 'COMPLETED' },
      });

      const res = await fail(f.driverToken, f.orderId, {
        reason: 'CUSTOMER_ABSENT',
      });

      record({
        section: S10,
        no: 5,
        name: 'Trip ليست نشطة',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#6 delivery already delivered', async () => {
      const f = await freshStartedTrip();
      const otp = outbox.otps[outbox.otps.length - 1].otp;
      await api()
        .patch(`/delivery/orders/${f.orderId}/confirm`)
        .set('Authorization', `Bearer ${f.driverToken}`)
        .send({ otp });

      const res = await fail(f.driverToken, f.orderId, {
        reason: 'CUSTOMER_ABSENT',
      });

      record({
        section: S10,
        no: 6,
        name: 'Delivery تم تسليمها',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#7 delivery already failed', async () => {
      const f = await freshStartedTrip();
      await fail(f.driverToken, f.orderId, { reason: 'CUSTOMER_ABSENT' });

      const res = await fail(f.driverToken, f.orderId, {
        reason: 'ADDRESS_UNREACHABLE',
      });

      record({
        section: S10,
        no: 7,
        name: 'Delivery فشلت سابقًا',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#8 order not OUT_FOR_DELIVERY', async () => {
      const f = await freshStartedTrip();
      await h.prisma.order.update({
        where: { id: f.orderId },
        data: { status: 'READY_FOR_DELIVERY' },
      });

      const res = await fail(f.driverToken, f.orderId, {
        reason: 'CUSTOMER_ABSENT',
      });

      record({
        section: S10,
        no: 8,
        name: 'Order غير OUT_FOR_DELIVERY',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#9 failure reason and notes are stored', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: good.orderId },
      });

      record({
        section: S10,
        no: 9,
        name: 'التحقق من حفظ سبب الفشل',
        expected: 'CUSTOMER_ABSENT + notes + failedAt',
        actual: `reason=${delivery.failureReason}, notes=${delivery.failureNotes}, failedAt=${delivery.failedAt ? 'set' : 'null'}`,
        ok:
          delivery.failureReason === 'CUSTOMER_ABSENT' &&
          delivery.failureNotes === 'Nobody answered the door' &&
          !!delivery.failedAt,
      });
      expect.soft(delivery.failureReason).toBe('CUSTOMER_ABSENT');
    });

    it('#10 order moves to RETURNING', async () => {
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: good.orderId },
      });
      const event = await h.prisma.orderEvent.findFirst({
        where: { orderId: good.orderId, type: 'DELIVERY_FAILED' },
      });

      record({
        section: S10,
        no: 10,
        name: 'التحقق من انتقال الطلب',
        expected: 'RETURNING with DELIVERY_FAILED event',
        actual: `status=${order.status}, event=${!!event}`,
        ok: order.status === 'RETURNING' && !!event,
      });
      expect.soft(order.status).toBe('RETURNING');
    });
  });
});

// ── §11 ------------------------------------------------------------
describe('§11 return-trip', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S11 = '11';
  const api = () => request(h.http());

  const returnTrip = (token: string, tripId: number | string) =>
    api()
      .patch(`/delivery/trips/${tripId}/return`)
      .set('Authorization', `Bearer ${token}`);

  type Fresh = { driverId: number; driverToken: string; orderId: number; tripId: number };

  async function startedTrip(orderCount = 1): Promise<Fresh & { orderIds: number[] }> {
    const driver = await newDriver(h, base.branch1Id);
    const orderIds: number[] = [];
    for (let i = 0; i < orderCount; i++) {
      const order = await makeReadyOrder(h, { base });
      orderIds.push(order.id);
    }

    const created = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds,
      });

    const started = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    if (started.status !== 200) {
      throw new Error(`start failed: ${started.status} ${describeBody(started.body)}`);
    }

    return {
      driverId: driver.user.id,
      driverToken: driver.token,
      orderId: orderIds[0],
      tripId: created.body.id,
      orderIds,
    };
  }

  async function deliverAndCollect(f: Fresh & { orderIds: number[] }) {
    for (const orderId of f.orderIds) {
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      const sent = outbox.otps.filter(
        (o) => o.orderNumber === order.orderNumber,
      ).pop();

      if (!sent) {
        throw new Error(`no OTP captured for ${order.orderNumber}`);
      }

      const confirmed = await api()
        .patch(`/delivery/orders/${orderId}/confirm`)
        .set('Authorization', `Bearer ${f.driverToken}`)
        .send({ otp: sent.otp });

      if (confirmed.status !== 200) {
        throw new Error(
          `confirm failed for ${orderId}: ${confirmed.status} ${describeBody(confirmed.body)}`,
        );
      }

      const collected = await api()
        .patch(`/delivery/orders/${orderId}/collect-cash`)
        .set('Authorization', `Bearer ${f.driverToken}`);

      if (collected.status !== 200) {
        throw new Error(
          `collect failed for ${orderId}: ${collected.status} ${describeBody(collected.body)}`,
        );
      }
    }
  }
  describe('§11 Return Trip to Branch', () => {
    it('#1 returns a trip whose deliveries are finalized', async () => {
      const f = await startedTrip(1);
      await deliverAndCollect(f);

      const res = await returnTrip(f.driverToken, f.tripId);

      record({
        section: S11,
        no: 1,
        name: 'إنهاء التوصيل والعودة للفرع',
        expected: '200 and trip RETURNING',
        actual: `${res.status} status=${res.body?.trip?.status ?? describeBody(res.body)}`,
        ok: res.status === 200 && res.body?.trip?.status === 'RETURNING',
      });
      expect.soft(res.status).toBe(200);
    });

    it('#2 another driver cannot return my trip', async () => {
      const f = await startedTrip(1);
      await deliverAndCollect(f);
      const other = await newDriver(h, base.branch1Id);

      const res = await returnTrip(other.token, f.tripId);

      record({
        section: S11,
        no: 2,
        name: 'Driver غير صاحب الرحلة',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#3 trip not IN_PROGRESS', async () => {
      const f = await startedTrip(1);
      await deliverAndCollect(f);
      await h.prisma.deliveryTrip.update({
        where: { id: f.tripId },
        data: { status: 'PLANNED' },
      });

      const res = await returnTrip(f.driverToken, f.tripId);

      record({
        section: S11,
        no: 3,
        name: 'Trip ليست IN_PROGRESS',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#4 trip not found', async () => {
      const f = await startedTrip(1);
      const res = await returnTrip(f.driverToken, 999999);

      record({
        section: S11,
        no: 4,
        name: 'Trip غير موجودة',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#5 returning twice', async () => {
      const f = await startedTrip(1);
      await deliverAndCollect(f);
      await returnTrip(f.driverToken, f.tripId);

      const res = await returnTrip(f.driverToken, f.tripId);

      record({
        section: S11,
        no: 5,
        name: 'محاولة العودة مرتين',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#6 trip with unfinished deliveries', async () => {
      const f = await startedTrip(2);

      const res = await returnTrip(f.driverToken, f.tripId);

      record({
        section: S11,
        no: 6,
        name: 'Trip بها طلبات لم يتم إنهاؤها',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#7 failed orders stay receivable and inspectable', async () => {
      const f = await startedTrip(1);

      await api()
        .patch(`/delivery/orders/${f.orderId}/fail`)
        .set('Authorization', `Bearer ${f.driverToken}`)
        .send({ reason: 'CUSTOMER_ABSENT' });

      const returned = await returnTrip(f.driverToken, f.tripId);

      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: f.orderId },
      });
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: f.orderId },
      });
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });

      record({
        section: S11,
        no: 7,
        name: 'التحقق من حالة الطلبات الفاشلة',
        expected: 'trip RETURNING, delivery FAILED, order RETURNING, allocations RESERVED',
        actual: `return=${returned.status}, delivery=${delivery.status}, order=${order.status}, allocations=${allocations.map((a) => a.status).join(',')}`,
        ok:
          returned.status === 200 &&
          delivery.status === 'FAILED' &&
          order.status === 'RETURNING' &&
          allocations.every((a) => a.status === 'RESERVED'),
      });
      expect.soft(delivery.status).toBe('FAILED');
    });
  });
});

// ── §12 ------------------------------------------------------------
describe('§12 receive-returns', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S12 = '12';
  const api = () => request(h.http());

  const receive = (token: string, orderId: number | string) =>
    api()
      .patch(`/delivery/orders/${orderId}/receive-return`)
      .set('Authorization', `Bearer ${token}`);
  describe('§12 Receive Returns', () => {
    let goodOrderId: number;

    it('#1 receives a valid return', async () => {
      const f = await failedReturnedTrip(h, base);
      goodOrderId = f.orderId;

      const res = await receive(base.employeeAToken, f.orderId);
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: f.orderId },
      });

      record({
        section: S12,
        no: 1,
        name: 'استلام مرتجع صحيح',
        expected: '200 and delivery RETURNED',
        actual: `${res.status} delivery=${delivery.status}`,
        ok: res.status === 200 && delivery.status === 'RETURNED',
      });
      expect.soft(res.status).toBe(200);
      expect.soft(delivery.status).toBe('RETURNED');
    });

    it('#2 missing order', async () => {
      const res = await receive(base.employeeAToken, 999999);

      record({
        section: S12,
        no: 2,
        name: 'Order غير موجود',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#3 order without a delivery record', async () => {
      const order = await makeReadyOrder(h, { base, withDelivery: false });

      const res = await receive(base.employeeAToken, order.id);

      record({
        section: S12,
        no: 3,
        name: 'Delivery غير موجودة',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#4 delivery is not FAILED', async () => {
      const f = await failedReturnedTrip(h, base);
      await h.prisma.delivery.update({
        where: { orderId: f.orderId },
        data: { status: 'PICKED_UP' },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 4,
        name: 'Delivery ليست FAILED',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#5 trip is not RETURNING', async () => {
      const f = await failedReturnedTrip(h, base);
      await h.prisma.deliveryTrip.update({
        where: { id: f.tripId },
        data: { status: 'IN_PROGRESS' },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 5,
        name: 'Trip ليست RETURNING',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#6 employee from another branch', async () => {
      const f = await failedReturnedTrip(h, base);

      const res = await receive(base.employeeBToken, f.orderId);

      record({
        section: S12,
        no: 6,
        name: 'موظف من فرع آخر',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#7 employee not on duty', async () => {
      const f = await failedReturnedTrip(h, base);
      const offDuty = await h.createUser({
        name: 'Employee Off Duty',
        email: `off-duty-${Date.now()}@test.local`,
        phone: `+2010888${Math.floor(100000 + Math.random() * 899999)}`,
        role: 'EMPLOYEE',
        branches: [{ branchId: base.branch1Id, isOnDuty: false }],
      });
      const token = await h.tokenFor(offDuty.id);

      const res = await receive(token, f.orderId);

      record({
        section: S12,
        no: 7,
        name: 'موظف غير On Duty',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#8 missing allocations', async () => {
      const f = await failedReturnedTrip(h, base);
      await h.prisma.orderItemAllocation.deleteMany({
        where: { orderItem: { orderId: f.orderId } },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 8,
        name: 'Allocations غير موجودة',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#9 allocation is not RESERVED', async () => {
      const f = await failedReturnedTrip(h, base);
      await h.prisma.orderItemAllocation.updateMany({
        where: { orderItem: { orderId: f.orderId } },
        data: { status: 'RELEASED' },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 9,
        name: 'Allocation غير RESERVED',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#10 inventory belongs to another branch', async () => {
      const f = await failedReturnedTrip(h, base);

      const allocation = await h.prisma.orderItemAllocation.findFirstOrThrow({
        where: { orderItem: { orderId: f.orderId } },
        include: { inventory: true },
      });

      const foreignInventory = await h.prisma.inventory.upsert({
        where: {
          branchId_batchId: {
            branchId: base.branch2Id,
            batchId: allocation.inventory.batchId,
          },
        },
        update: { quantity: 100, reservedQuantity: 0 },
        create: {
          branchId: base.branch2Id,
          batchId: allocation.inventory.batchId,
          quantity: 100,
          reservedQuantity: 0,
        },
      });

      await h.prisma.orderItemAllocation.update({
        where: { id: allocation.id },
        data: { inventoryId: foreignInventory.id },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 10,
        name: 'Inventory من فرع آخر',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#11 reserved quantity is insufficient', async () => {
      const f = await failedReturnedTrip(h, base);

      const allocation = await h.prisma.orderItemAllocation.findFirstOrThrow({
        where: { orderItem: { orderId: f.orderId } },
      });

      await h.prisma.inventory.update({
        where: { id: allocation.inventoryId },
        data: { reservedQuantity: 0 },
      });

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 11,
        name: 'Reserved Quantity غير كافية',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#12 receiving the same return twice', async () => {
      const f = await failedReturnedTrip(h, base);
      await receive(base.employeeAToken, f.orderId);

      const res = await receive(base.employeeAToken, f.orderId);

      record({
        section: S12,
        no: 12,
        name: 'استلام نفس المرتجع مرتين',
        expected: '409',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#13 returnedAt is stored', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: goodOrderId },
      });

      record({
        section: S12,
        no: 13,
        name: 'التحقق من returnedAt',
        expected: 'set',
        actual: `${delivery.returnedAt ? 'set' : 'null'}`,
        ok: !!delivery.returnedAt,
      });
      expect.soft(delivery.returnedAt).toBeTruthy();
    });

    it('#14 returnReceivedById is the receiving employee', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: goodOrderId },
      });

      record({
        section: S12,
        no: 14,
        name: 'التحقق من returnReceivedById',
        expected: `employee ${base.employeeAId}`,
        actual: `${delivery.returnReceivedById}`,
        ok: delivery.returnReceivedById === base.employeeAId,
      });
      expect.soft(delivery.returnReceivedById).toBe(base.employeeAId);
    });
  });
});

// ── §13 ------------------------------------------------------------
describe('§13 inspect-returns', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S13 = '13';
  const api = () => request(h.http());

  const inspect = (token: string, orderId: number | string, body: unknown) =>
    api()
      .patch(`/delivery/orders/${orderId}/inspect-return`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  /** Two-line order so "some damaged" can be tested. */
  async function twoLineOrder() {
    const invA = await h.prisma.inventory.findFirstOrThrow({
      where: { branchId: base.branch1Id, batch: { productId: base.productAId } },
    });
    const invB = await h.prisma.inventory.findFirstOrThrow({
      where: { branchId: base.branch1Id, batch: { productId: base.productBId } },
    });

    return h.seedOrder({
      userId: base.customerAId,
      branchId: base.branch1Id,
      lines: [
        {
          productId: base.productAId,
          batchId: invA.batchId,
          inventoryId: invA.id,
          quantity: 2,
          unitPrice: 50,
        },
        {
          productId: base.productBId,
          batchId: invB.batchId,
          inventoryId: invB.id,
          quantity: 3,
          unitPrice: 80,
        },
      ],
    });
  }

  async function returnedOrder(opts: { twoLines?: boolean } = {}) {
    const order = opts.twoLines ? await twoLineOrder() : undefined;
    const f = await failedReturnedTrip(h, base, { order });

    const received = await api()
      .patch(`/delivery/orders/${f.orderId}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);

    if (received.status !== 200) {
      throw new Error(`receive failed: ${received.status}`);
    }

    const allocations = await h.prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: f.orderId } },
      include: { inventory: true },
      orderBy: { id: 'asc' },
    });

    return { ...f, allocations };
  }
  describe('§13 Inspect Returned Products', () => {
    let inspectedOrderId: number;
    let inspectedAllocationIds: number[];
    let reservedReleaseCheck:
      | {
          beforeReserved: number;
          afterReserved: number;
          reservedQty: number;
          beforeQuantity: number;
          afterQuantity: number;
        }
      | undefined;

    it('#1 inspects every allocation', async () => {
      const f = await returnedOrder();
      inspectedOrderId = f.orderId;
      inspectedAllocationIds = f.allocations.map((a) => a.id);

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: f.allocations.map((a) => ({
          allocationId: a.id,
          damagedQuantity: 0,
        })),
      });

      const after = await h.prisma.orderItemAllocation.findMany({
        where: { id: { in: inspectedAllocationIds } },
      });

      record({
        section: S13,
        no: 1,
        name: 'فحص كل Allocations',
        expected: '200 and every allocation RELEASED',
        actual: `${res.status} statuses=${after.map((a) => a.status).join(',')}`,
        ok: res.status === 200 && after.every((a) => a.status === 'RELEASED'),
      });
      expect.soft(res.status).toBe(200);
    });

    it('#2 all products intact means zero damaged', async () => {
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { id: { in: inspectedAllocationIds } },
      });

      record({
        section: S13,
        no: 2,
        name: 'كل المنتجات سليمة',
        expected: 'damagedQuantity = 0',
        actual: allocations.map((a) => a.damagedQuantity).join(','),
        ok: allocations.every((a) => a.damagedQuantity === 0),
      });
      expect.soft(allocations.every((a) => a.damagedQuantity === 0)).toBe(true);
    });

    it('#3 only the damaged quantity is deducted', async () => {
      const f = await returnedOrder({ twoLines: true });
      const [first, second] = f.allocations;

      const beforeA = first.inventory.quantity;
      const beforeB = second.inventory.quantity;

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [
          { allocationId: first.id, damagedQuantity: 1 },
          { allocationId: second.id, damagedQuantity: 0 },
        ],
      });

      const afterA = await h.prisma.inventory.findUniqueOrThrow({
        where: { id: first.inventoryId },
      });
      const afterB = await h.prisma.inventory.findUniqueOrThrow({
        where: { id: second.inventoryId },
      });

      record({
        section: S13,
        no: 3,
        name: 'بعض المنتجات تالفة',
        expected: 'only the damaged item is deducted',
        actual: `${res.status} A:${beforeA}->${afterA.quantity}, B:${beforeB}->${afterB.quantity}`,
        ok:
          res.status === 200 &&
          afterA.quantity === beforeA - 1 &&
          afterB.quantity === beforeB,
      });
      expect.soft(afterA.quantity).toBe(beforeA - 1);
      expect.soft(afterB.quantity).toBe(beforeB);
    });

    it('#4 all products damaged deducts the full quantity', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];
      const before = allocation.inventory.quantity;

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [
          {
            allocationId: allocation.id,
            damagedQuantity: allocation.quantity,
          },
        ],
      });

      const after = await h.prisma.inventory.findUniqueOrThrow({
        where: { id: allocation.inventoryId },
      });

      record({
        section: S13,
        no: 4,
        name: 'كل المنتجات تالفة',
        expected: `inventory ${before} -> ${before - allocation.quantity}`,
        actual: `${res.status} ${before} -> ${after.quantity}`,
        ok: res.status === 200 && after.quantity === before - allocation.quantity,
      });
      expect.soft(after.quantity).toBe(before - allocation.quantity);
    });

    it('#5 damaged quantity above the allocation', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [
          {
            allocationId: allocation.id,
            damagedQuantity: allocation.quantity + 1,
          },
        ],
      });

      record({
        section: S13,
        no: 5,
        name: 'Damaged Quantity أكبر من Allocation',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409 || res.status === 400,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#6 unknown allocation', async () => {
      const f = await returnedOrder();

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [{ allocationId: 999999, damagedQuantity: 0 }],
      });

      record({
        section: S13,
        no: 6,
        name: 'Allocation غير موجودة',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400 || res.status === 409,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#7 duplicate allocation in the request', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [
          { allocationId: allocation.id, damagedQuantity: 0 },
          { allocationId: allocation.id, damagedQuantity: 0 },
        ],
      });

      record({
        section: S13,
        no: 7,
        name: 'Allocation مكررة في الطلب',
        expected: '400 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400,
      });
      expect.soft(res.status).toBe(400);
    });

    it('#8 an allocation left out of the request', async () => {
      const f = await returnedOrder({ twoLines: true });

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [{ allocationId: f.allocations[0].id, damagedQuantity: 0 }],
      });

      record({
        section: S13,
        no: 8,
        name: 'Allocation لم يتم إرسالها للفحص',
        expected: '400 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400,
      });
      expect.soft(res.status).toBe(400);
    });

    it('#9 allocation is not RESERVED', async () => {
      const f = await returnedOrder();
      await h.prisma.orderItemAllocation.update({
        where: { id: f.allocations[0].id },
        data: { status: 'CONSUMED' },
      });

      const res = await inspect(base.employeeAToken, f.orderId, {
        items: [{ allocationId: f.allocations[0].id, damagedQuantity: 0 }],
      });

      record({
        section: S13,
        no: 9,
        name: 'Allocation ليست RESERVED',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#10 inventory is insufficient for the damaged quantity', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];
      const before = allocation.inventory.quantity;
      await h.prisma.inventory.update({
        where: { id: allocation.inventoryId },
        data: { quantity: 0 },
      });

      let res: { status: number; body: unknown };
      try {
        res = await inspect(base.employeeAToken, f.orderId, {
          items: [{ allocationId: allocation.id, damagedQuantity: 1 }],
        });
      } finally {
        await h.prisma.inventory.update({
          where: { id: allocation.inventoryId },
          data: { quantity: before },
        });
      }

      record({
        section: S13,
        no: 10,
        name: 'Inventory غير كافٍ',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#11 employee from another branch', async () => {
      const f = await returnedOrder();

      const res = await inspect(base.employeeBToken, f.orderId, {
        items: [{ allocationId: f.allocations[0].id, damagedQuantity: 0 }],
      });

      record({
        section: S13,
        no: 11,
        name: 'موظف من فرع آخر',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#12 employee not on duty', async () => {
      const f = await returnedOrder();
      const offDuty = await h.createUser({
        name: 'Inspector Off Duty',
        email: `inspector-off-${Date.now()}@test.local`,
        phone: `+2010777${Math.floor(100000 + Math.random() * 899999)}`,
        role: 'EMPLOYEE',
        branches: [{ branchId: base.branch1Id, isOnDuty: false }],
      });
      const token = await h.tokenFor(offDuty.id);

      const res = await inspect(token, f.orderId, {
        items: [{ allocationId: f.allocations[0].id, damagedQuantity: 0 }],
      });

      record({
        section: S13,
        no: 12,
        name: 'موظف غير On Duty',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#13 inspecting an already inspected return', async () => {
      const res = await inspect(base.employeeAToken, inspectedOrderId, {
        items: inspectedAllocationIds.map((id) => ({
          allocationId: id,
          damagedQuantity: 0,
        })),
      });

      record({
        section: S13,
        no: 13,
        name: 'فحص مرتجع سبق فحصه',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#14 inventory reflects the inspection', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];

      const before = await h.prisma.inventory.findUniqueOrThrow({
        where: { id: allocation.inventoryId },
      });

      await inspect(base.employeeAToken, f.orderId, {
        items: [{ allocationId: allocation.id, damagedQuantity: 1 }],
      });

      const after = await h.prisma.inventory.findUniqueOrThrow({
        where: { id: allocation.inventoryId },
      });

      reservedReleaseCheck = {
        beforeReserved: before.reservedQuantity,
        afterReserved: after.reservedQuantity,
        reservedQty: allocation.quantity,
        beforeQuantity: before.quantity,
        afterQuantity: after.quantity,
      };

      record({
        section: S13,
        no: 14,
        name: 'التحقق من تحديث Inventory',
        expected: 'quantity drops by the damaged units only',
        actual: `qty ${before.quantity}->${after.quantity} (damaged=1)`,
        ok: after.quantity === before.quantity - 1,
      });
      expect.soft(after.quantity).toBe(before.quantity - 1);
    });

    it('#15 reserved quantity is released', async () => {
      const check = reservedReleaseCheck!;

      record({
        section: S13,
        no: 15,
        name: 'التحقق من تحرير Reserved Quantity',
        expected: `reserved ${check.beforeReserved} -> ${check.beforeReserved - check.reservedQty}`,
        actual: `reserved ${check.beforeReserved} -> ${check.afterReserved}`,
        ok: check.afterReserved === check.beforeReserved - check.reservedQty,
      });
      expect.soft(check.afterReserved).toBe(
        check.beforeReserved - check.reservedQty,
      );
    });

    it('#16 damaged stock movement', async () => {
      const f = await returnedOrder();
      const allocation = f.allocations[0];

      await inspect(base.employeeAToken, f.orderId, {
        items: [{ allocationId: allocation.id, damagedQuantity: 1 }],
      });

      const movement = await h.prisma.stockMovement.findFirst({
        where: { inventoryId: allocation.inventoryId, type: 'DAMAGED' },
        orderBy: { id: 'desc' },
      });

      record({
        section: S13,
        no: 16,
        name: 'التحقق من Stock Movement للتالف',
        expected: 'DAMAGED movement of quantity 1',
        actual: `${movement?.type} qty=${movement?.quantity} before=${movement?.quantityBefore} after=${movement?.quantityAfter}`,
        ok:
          movement?.type === 'DAMAGED' &&
          movement.quantity === 1 &&
          movement.quantityBefore - movement.quantity === movement.quantityAfter,
      });
      expect.soft(movement?.type).toBe('DAMAGED');
    });

    it('#17 allocation is RELEASED', async () => {
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { id: { in: inspectedAllocationIds } },
      });

      record({
        section: S13,
        no: 17,
        name: 'التحقق من Allocation',
        expected: 'RELEASED',
        actual: allocations.map((a) => a.status).join(','),
        ok: allocations.every((a) => a.status === 'RELEASED'),
      });
      expect.soft(allocations.every((a) => a.status === 'RELEASED')).toBe(true);
    });

    it('#18 inspectedAt is stored', async () => {
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { id: { in: inspectedAllocationIds } },
      });

      record({
        section: S13,
        no: 18,
        name: 'التحقق من inspectedAt',
        expected: 'set on every allocation',
        actual: allocations.map((a) => (a.inspectedAt ? 'set' : 'null')).join(','),
        ok: allocations.every((a) => !!a.inspectedAt),
      });
      expect.soft(allocations.every((a) => !!a.inspectedAt)).toBe(true);
    });

    it('#19 inspectedById is the inspecting employee', async () => {
      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { id: { in: inspectedAllocationIds } },
      });

      record({
        section: S13,
        no: 19,
        name: 'التحقق من inspectedById',
        expected: `employee ${base.employeeAId}`,
        actual: allocations.map((a) => a.inspectedById).join(','),
        ok: allocations.every((a) => a.inspectedById === base.employeeAId),
      });
      expect.soft(
        allocations.every((a) => a.inspectedById === base.employeeAId),
      ).toBe(true);
    });

    it('#20 order is CANCELLED', async () => {
      const order = await h.prisma.order.findUniqueOrThrow({
        where: { id: inspectedOrderId },
      });

      record({
        section: S13,
        no: 20,
        name: 'التحقق من Order',
        expected: 'CANCELLED with reason DELIVERY_FAILED',
        actual: `${order.status} reason=${order.cancellationReason}`,
        ok:
          order.status === 'CANCELLED' &&
          order.cancellationReason === 'DELIVERY_FAILED',
      });
      expect.soft(order.status).toBe('CANCELLED');
    });
  });
});
