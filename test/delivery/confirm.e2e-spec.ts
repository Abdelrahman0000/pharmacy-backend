/**
 * §9 Confirm Delivery (plan cases 1-21).
 * Endpoint: PATCH /delivery/orders/:orderId/confirm
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness, outbox } from './harness.js';
import { buildBase, makeReadyOrder, newDriver, Base } from './fixture.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '9';
const NAME = 'confirm-delivery';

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

const confirm = (token: string, orderId: number | string, body: unknown) =>
  api()
    .patch(`/delivery/orders/${orderId}/confirm`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);

type Fresh = {
  driverId: number;
  driverToken: string;
  orderId: number;
  tripId: number;
  otp: string;
};

async function freshStartedTrip(opts: { driverOpts?: any } = {}): Promise<Fresh> {
  const driver = await newDriver(h, base.branch1Id, opts.driverOpts ?? {});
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
    throw new Error(`start failed: ${started.status} ${describeBody(started.body)}`);
  }

  const sent = outbox.otps[outbox.otps.length - 1];

  return {
    driverId: driver.user.id,
    driverToken: driver.token,
    orderId: order.id,
    tripId: created.body.id,
    otp: sent.otp,
  };
}

describe('§9 Confirm Delivery', () => {
  let good: Fresh;

  it('#1 correct OTP confirms the delivery', async () => {
    good = await freshStartedTrip();

    const res = await confirm(good.driverToken, good.orderId, {
      otp: good.otp,
    });

    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: good.orderId },
    });
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: good.orderId },
    });

    record({
      section: SECTION,
      no: 1,
      name: 'OTP صحيحة',
      expected: '200, delivery DELIVERED, order DELIVERED',
      actual: `${res.status} delivery=${delivery.status}, order=${order.status}`,
      ok:
        res.status === 200 &&
        delivery.status === 'DELIVERED' &&
        order.status === 'DELIVERED',
    });
    expect.soft(res.status).toBe(200);
  });

  it('#2 wrong OTP is rejected and counts an attempt', async () => {
    const f = await freshStartedTrip();

    const res = await confirm(f.driverToken, f.orderId, { otp: '000000' });
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: f.orderId },
    });

    record({
      section: SECTION,
      no: 2,
      name: 'OTP خاطئة',
      expected: '401 and otpAttempts=1',
      actual: `${res.status} ${describeBody(res.body)}, attempts=${delivery.otpAttempts}`,
      ok: res.status === 401 && delivery.otpAttempts === 1,
    });
    expect.soft(res.status).toBe(401);
    expect.soft(delivery.otpAttempts).toBe(1);
  });

  it('#3 five wrong OTPs lock the attempts', async () => {
    const f = await freshStartedTrip();

    for (let i = 0; i < 5; i++) {
      await confirm(f.driverToken, f.orderId, { otp: '000000' });
    }

    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: f.orderId },
    });
    const lockedEvent = await h.prisma.orderEvent.findFirst({
      where: { orderId: f.orderId, type: 'OTP_LOCKED' },
    });

    record({
      section: SECTION,
      no: 3,
      name: 'OTP خاطئة 5 مرات',
      expected: 'otpAttempts=5, otpHash cleared, OTP_LOCKED event',
      actual: `attempts=${delivery.otpAttempts}, hash=${delivery.otpHash}, event=${!!lockedEvent}`,
      ok:
        delivery.otpAttempts === 5 &&
        delivery.otpHash === null &&
        !!lockedEvent,
    });
    expect.soft(delivery.otpAttempts).toBe(5);
    expect.soft(delivery.otpHash).toBeNull();
  });

  it('#4 OTP after the lock is rejected', async () => {
    const f = await freshStartedTrip();
    for (let i = 0; i < 5; i++) {
      await confirm(f.driverToken, f.orderId, { otp: '000000' });
    }

    const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: f.orderId },
    });

    record({
      section: SECTION,
      no: 4,
      name: 'OTP بعد القفل',
      expected: 'rejected and delivery stays PICKED_UP',
      actual: `${res.status} ${describeBody(res.body)}, status=${delivery.status}`,
      ok: res.status === 401 && delivery.status === 'PICKED_UP',
    });
    expect.soft(res.status).toBe(401);
  });

  it('#5 missing OTP', async () => {
    const f = await freshStartedTrip();

    const res = await confirm(f.driverToken, f.orderId, {});

    record({
      section: SECTION,
      no: 5,
      name: 'OTP غير موجودة',
      expected: '400 validation',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 400,
    });
    expect.soft(res.status).toBe(400);
  });

  it('#6 another driver cannot confirm my delivery', async () => {
    const f = await freshStartedTrip();
    const other = await newDriver(h, base.branch1Id);

    const res = await confirm(other.token, f.orderId, { otp: f.otp });

    record({
      section: SECTION,
      no: 6,
      name: 'Driver ليس صاحب الرحلة',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#7 trip not in progress', async () => {
    const f = await freshStartedTrip();
    await h.prisma.deliveryTrip.update({
      where: { id: f.tripId },
      data: { status: 'RETURNING' },
    });

    const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });

    record({
      section: SECTION,
      no: 7,
      name: 'Trip ليست IN_PROGRESS',
      expected: '409',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#8 delivery not PICKED_UP', async () => {
    const f = await freshStartedTrip();
    await h.prisma.delivery.update({
      where: { orderId: f.orderId },
      data: { status: 'ASSIGNED' },
    });

    const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });

    record({
      section: SECTION,
      no: 8,
      name: 'Delivery ليست PICKED_UP',
      expected: '409',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#9 order not OUT_FOR_DELIVERY', async () => {
    const f = await freshStartedTrip();
    await h.prisma.order.update({
      where: { id: f.orderId },
      data: { status: 'READY_FOR_DELIVERY' },
    });

    const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });

    record({
      section: SECTION,
      no: 9,
      name: 'Order ليست OUT_FOR_DELIVERY',
      expected: '409',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#10 already delivered delivery', async () => {
    const res = await confirm(good.driverToken, good.orderId, {
      otp: good.otp,
    });

    record({
      section: SECTION,
      no: 10,
      name: 'Delivery تم تسليمها سابقًا',
      expected: '409',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 409,
    });
    expect.soft(res.status).toBe(409);
  });

  it("#11 a valid OTP of another order is rejected", async () => {
    const first = await freshStartedTrip();
    const second = await freshStartedTrip();

    const res = await confirm(second.driverToken, second.orderId, {
      otp: first.otp,
    });

    record({
      section: SECTION,
      no: 11,
      name: 'OTP صحيحة لطلب آخر',
      expected: '401 rejected',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 401,
    });
    expect.soft(res.status).toBe(401);
  });

  it('#12 inactive driver', async () => {
    const f = await freshStartedTrip();
    await h.prisma.user.update({
      where: { id: f.driverId },
      data: { isActive: false },
    });

    const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });

    record({
      section: SECTION,
      no: 12,
      name: 'Driver غير نشط',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#13 driver with a different job title', async () => {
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
      data: { tripId: trip.id, stopOrder: 1, status: 'PICKED_UP' },
    });

    const res = await confirm(driver.token, order.id, { otp: '123456' });

    record({
      section: SECTION,
      no: 13,
      name: 'Job Title غير صحيح',
      expected: '403',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#14 inactive role', async () => {
    const f = await freshStartedTrip();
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
      const res = await confirm(f.driverToken, f.orderId, { otp: f.otp });
      status = res.status;
      body = res.body;
    } finally {
      await h.prisma.role.update({
        where: { id: role.id },
        data: { isActive: true },
      });
    }

    record({
      section: SECTION,
      no: 14,
      name: 'Role غير نشط',
      expected: '403',
      actual: `${status} ${describeBody(body)}`,
      ok: status === 403,
    });
    expect.soft(status).toBe(403);
  });

  it('#15 exactly one sale is created', async () => {
    const sales = await h.prisma.sales.findMany({
      where: { orderId: good.orderId },
    });
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: good.orderId },
    });

    record({
      section: SECTION,
      no: 15,
      name: 'التحقق من إنشاء Sale',
      expected: 'exactly one sale with DEL- invoice and the order totals',
      actual: `count=${sales.length}, invoice=${sales[0]?.invoiceNumber}, total=${sales[0]?.totalAmount}, orderTotal=${order.totalAmount}`,
      ok:
        sales.length === 1 &&
        sales[0].invoiceNumber === `DEL-${order.orderNumber}` &&
        Number(sales[0].totalAmount) === Number(order.totalAmount),
    });
    expect.soft(sales.length).toBe(1);
  });

  it('#16 sale items match the order', async () => {
    const sale = await h.prisma.sales.findFirstOrThrow({
      where: { orderId: good.orderId },
      include: { items: true },
    });
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: good.orderId },
      include: { items: true },
    });

    const orderQty = order.items.reduce((s, i) => s + i.quantity, 0);
    const saleQty = sale.items.reduce((s, i) => s + i.quantity, 0);
    const priceMatch = sale.items.every((si) => {
      const oi = order.items.find((i) => i.productId === si.productId);
      return oi && Number(oi.unitPrice) === Number(si.unitPrice);
    });

    record({
      section: SECTION,
      no: 16,
      name: 'التحقق من إنشاء Sales Items',
      expected: 'same quantity and unit prices as the order',
      actual: `orderQty=${orderQty}, saleQty=${saleQty}, priceMatch=${priceMatch}`,
      ok: orderQty === saleQty && priceMatch,
    });
    expect.soft(saleQty).toBe(orderQty);
  });

  it('#17 inventory is deducted', async () => {
    const sale = await h.prisma.sales.findFirstOrThrow({
      where: { orderId: good.orderId },
    });
    const movements = await h.prisma.stockMovement.findMany({
      where: { saleId: sale.id },
      include: { inventory: true },
    });
    const movement = movements[0];

    record({
      section: SECTION,
      no: 17,
      name: 'التحقق من خصم المخزون',
      expected: 'SALE movement per batch with quantityAfter = before - qty',
      actual: `movements=${movements.length}, qty=${movement?.quantity}, before=${movement?.quantityBefore}, after=${movement?.quantityAfter}, type=${movement?.type}`,
      ok:
        movements.length > 0 &&
        movements.every(
          (m) =>
            m.type === 'SALE' &&
            m.quantityBefore - m.quantity === m.quantityAfter,
        ),
    });
    expect.soft(movements.length).toBeGreaterThan(0);
  });

  it('#18 allocations become CONSUMED', async () => {
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: good.orderId },
      include: { items: { include: { allocations: true } } },
    });
    const allocations = order.items.flatMap((i) => i.allocations);

    record({
      section: SECTION,
      no: 18,
      name: 'التحقق من Allocation',
      expected: 'all CONSUMED with consumedAt',
      actual: `${allocations.map((a) => `${a.status}/${a.consumedAt ? 'set' : 'null'}`).join(',')}`,
      ok: allocations.every((a) => a.status === 'CONSUMED' && a.consumedAt),
    });
    expect.soft(allocations.every((a) => a.status === 'CONSUMED')).toBe(true);
  });

  it('#19 order is DELIVERED', async () => {
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: good.orderId },
    });

    record({
      section: SECTION,
      no: 19,
      name: 'التحقق من Order',
      expected: 'DELIVERED with deliveredAt',
      actual: `${order.status} deliveredAt=${order.deliveredAt ? 'set' : 'null'}`,
      ok: order.status === 'DELIVERED' && !!order.deliveredAt,
    });
    expect.soft(order.status).toBe('DELIVERED');
  });

  it('#20 delivery is DELIVERED with OTP confirmation', async () => {
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: good.orderId },
    });

    record({
      section: SECTION,
      no: 20,
      name: 'التحقق من Delivery',
      expected: 'DELIVERED, method OTP, otpHash cleared',
      actual: `${delivery.status}, method=${delivery.confirmationMethod}, hash=${delivery.otpHash}`,
      ok:
        delivery.status === 'DELIVERED' &&
        delivery.confirmationMethod === 'OTP' &&
        delivery.otpHash === null,
    });
    expect.soft(delivery.status).toBe('DELIVERED');
  });

  it('#21 repeating the confirmation creates no extra sale', async () => {
    await confirm(good.driverToken, good.orderId, { otp: good.otp });

    const sales = await h.prisma.sales.count({
      where: { orderId: good.orderId },
    });
    const movements = await h.prisma.stockMovement.count({
      where: { sale: { orderId: good.orderId } },
    });

    record({
      section: SECTION,
      no: 21,
      name: 'إعادة نفس الطلب',
      expected: 'still one sale, stock deducted once',
      actual: `sales=${sales}, movements=${movements}`,
      ok: sales === 1,
    });
    expect.soft(sales).toBe(1);
  });
});
