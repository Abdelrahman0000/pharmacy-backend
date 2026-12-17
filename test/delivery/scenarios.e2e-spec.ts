/**
 * §19 End-to-end scenarios A, B and C (plan section 19).
 * Everything goes through the real HTTP surface: cart -> checkout -> prepare ->
 * ready -> trip -> start -> confirm/fail -> collect -> return -> receive ->
 * inspect -> complete.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness, outbox } from './harness.js';
import { buildBase, newDriver, Base } from './fixture.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '19';
const NAME = 'e2e-scenarios';

let h: Harness;
let base: Base;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();
  base = await buildBase(h);

  const cairo = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    weekday: 'short',
  }).format(new Date());
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  for (const branchId of [base.branch1Id, base.branch2Id]) {
    await h.prisma.branchSchedule.create({
      data: {
        branchId,
        dayOfWeek: map[cairo],
        opensAtMinutes: 0,
        closesAtMinutes: 1439,
        isClosed: false,
      },
    });
  }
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

let checkoutSeq = 0;

async function placeOrder(token: string, addressId: number, quantity = 1) {
  const cart = await api()
    .post('/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({
      branchId: base.branch1Id,
      productId: base.productAId,
      quantity,
    });

  if (cart.status !== 201 && cart.status !== 200) {
    throw new Error(`cart failed: ${cart.status} ${describeBody(cart.body)}`);
  }

  const checkout = await api()
    .post('/checkout')
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', `e2e-${Date.now()}-${++checkoutSeq}`)
    .send({
      addressId,
      service: 'STANDARD',
      recipientName: 'Recipient',
      recipientPhone: '+201000000999',
    });

  if (checkout.status !== 201 && checkout.status !== 200) {
    throw new Error(
      `checkout failed: ${checkout.status} ${describeBody(checkout.body)}`,
    );
  }

  return checkout.body;
}

async function prepareAndReady(orderId: number, token: string) {
  const prepare = await api()
    .patch(`/orders/${orderId}/prepare`)
    .set('Authorization', `Bearer ${token}`);
  const ready = await api()
    .patch(`/orders/${orderId}/ready`)
    .set('Authorization', `Bearer ${token}`);

  if (prepare.status !== 200 || ready.status !== 200) {
    throw new Error(
      `prepare/ready failed: ${prepare.status}/${ready.status} ${describeBody(ready.body)}`,
    );
  }
}

async function otpFor(orderId: number) {
  const order = await h.prisma.order.findUniqueOrThrow({
    where: { id: orderId },
  });
  const sent = outbox.otps
    .filter((o) => o.orderNumber === order.orderNumber)
    .pop();

  if (!sent) {
    throw new Error(`no OTP for ${order.orderNumber}`);
  }

  return sent.otp;
}

describe('§19 End-to-end scenarios', () => {
  it('Scenario A — a fully successful delivery', async () => {
    const order = await placeOrder(base.customerAToken, base.addressAId, 2);
    await prepareAndReady(order.id, base.employeeAToken);

    const driver = await newDriver(h, base.branch1Id);
    const trip = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

    const start = await api()
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    const otp = await otpFor(order.id);
    const confirm = await api()
      .patch(`/delivery/orders/${order.id}/confirm`)
      .set('Authorization', `Bearer ${driver.token}`)
      .send({ otp });

    const collect = await api()
      .patch(`/delivery/orders/${order.id}/collect-cash`)
      .set('Authorization', `Bearer ${driver.token}`);

    const back = await api()
      .patch(`/delivery/trips/${trip.body.id}/return`)
      .set('Authorization', `Bearer ${driver.token}`);

    const complete = await api()
      .patch(`/delivery/trips/${trip.body.id}/complete`)
      .set('Authorization', `Bearer ${driver.token}`);

    const finalOrder = await h.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { delivery: true, sale: true },
    });
    const finalTrip = await h.prisma.deliveryTrip.findUniqueOrThrow({
      where: { id: trip.body.id },
    });

    const ok =
      finalOrder.status === 'DELIVERED' &&
      finalOrder.paymentStatus === 'COLLECTED' &&
      finalOrder.delivery?.status === 'DELIVERED' &&
      finalTrip.status === 'COMPLETED' &&
      !!finalOrder.sale;

    record({
      section: SECTION,
      no: 1,
      name: 'Scenario A — توصيل ناجح بالكامل',
      expected: 'Order DELIVERED, Payment COLLECTED, Delivery DELIVERED, Trip COMPLETED',
      actual: `checkout=${order.status}, start=${start.status}, confirm=${confirm.status}, collect=${collect.status}, return=${back.status}, complete=${complete.status} | order=${finalOrder.status}/${finalOrder.paymentStatus}, delivery=${finalOrder.delivery?.status}, trip=${finalTrip.status}, sale=${!!finalOrder.sale}`,
      ok,
    });
    expect.soft(ok).toBe(true);
  });

  it('Scenario B — failed delivery, return and inspection', async () => {
    const order = await placeOrder(base.customerAToken, base.addressAId, 2);
    await prepareAndReady(order.id, base.employeeAToken);

    const driver = await newDriver(h, base.branch1Id);
    const trip = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });
    await api()
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    const fail = await api()
      .patch(`/delivery/orders/${order.id}/fail`)
      .set('Authorization', `Bearer ${driver.token}`)
      .send({ reason: 'CUSTOMER_ABSENT', notes: 'No answer' });

    const back = await api()
      .patch(`/delivery/trips/${trip.body.id}/return`)
      .set('Authorization', `Bearer ${driver.token}`);

    const receive = await api()
      .patch(`/delivery/orders/${order.id}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);

    const allocations = await h.prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: order.id } },
      include: { inventory: true },
    });

    const inspect = await api()
      .patch(`/delivery/orders/${order.id}/inspect-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`)
      .send({
        items: allocations.map((a) => ({
          allocationId: a.id,
          damagedQuantity: 1,
        })),
      });

    const complete = await api()
      .patch(`/delivery/trips/${trip.body.id}/complete`)
      .set('Authorization', `Bearer ${driver.token}`);

    const finalOrder = await h.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { delivery: true },
    });
    const finalAllocations = await h.prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: order.id } },
    });
    const finalTrip = await h.prisma.deliveryTrip.findUniqueOrThrow({
      where: { id: trip.body.id },
    });

    const ok =
      finalOrder.status === 'CANCELLED' &&
      finalAllocations.every((a) => a.status === 'RELEASED') &&
      finalTrip.status === 'COMPLETED';

    record({
      section: SECTION,
      no: 2,
      name: 'Scenario B — فشل التوصيل وإرجاع المنتجات',
      expected: 'Order CANCELLED, Allocations RELEASED, Trip COMPLETED',
      actual: `fail=${fail.status}, return=${back.status}, receive=${receive.status}, inspect=${inspect.status}, complete=${complete.status} | order=${finalOrder.status}, allocations=${finalAllocations.map((a) => a.status).join(',')}, trip=${finalTrip.status}`,
      ok,
    });
    expect.soft(ok).toBe(true);
  });

  it('Scenario C — a trip with successful and failed stops', async () => {
    const deliveredOrders: number[] = [];
    for (let i = 0; i < 2; i++) {
      const order = await placeOrder(base.customerAToken, base.addressAId, 1);
      await prepareAndReady(order.id, base.employeeAToken);
      deliveredOrders.push(order.id);
    }

    const failedOrder = await placeOrder(base.customerAToken, base.addressAId, 1);
    await prepareAndReady(failedOrder.id, base.employeeAToken);

    const driver = await newDriver(h, base.branch1Id);
    const trip = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [...deliveredOrders, failedOrder.id],
      });

    await api()
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    for (const orderId of deliveredOrders) {
      const otp = await otpFor(orderId);
      const confirm = await api()
        .patch(`/delivery/orders/${orderId}/confirm`)
        .set('Authorization', `Bearer ${driver.token}`)
        .send({ otp });
      if (confirm.status !== 200) {
        throw new Error(`confirm failed for ${orderId}: ${confirm.status}`);
      }
      await api()
        .patch(`/delivery/orders/${orderId}/collect-cash`)
        .set('Authorization', `Bearer ${driver.token}`);
    }

    await api()
      .patch(`/delivery/orders/${failedOrder.id}/fail`)
      .set('Authorization', `Bearer ${driver.token}`)
      .send({ reason: 'CUSTOMER_REFUSED' });

    const back = await api()
      .patch(`/delivery/trips/${trip.body.id}/return`)
      .set('Authorization', `Bearer ${driver.token}`);

    // Completing before the return is inspected must be refused.
    const tooEarly = await api()
      .patch(`/delivery/trips/${trip.body.id}/complete`)
      .set('Authorization', `Bearer ${driver.token}`);

    await api()
      .patch(`/delivery/orders/${failedOrder.id}/receive-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`);

    const allocations = await h.prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: failedOrder.id } },
    });
    await api()
      .patch(`/delivery/orders/${failedOrder.id}/inspect-return`)
      .set('Authorization', `Bearer ${base.employeeAToken}`)
      .send({
        items: allocations.map((a) => ({
          allocationId: a.id,
          damagedQuantity: 0,
        })),
      });

    const complete = await api()
      .patch(`/delivery/trips/${trip.body.id}/complete`)
      .set('Authorization', `Bearer ${driver.token}`);

    const finalTrip = await h.prisma.deliveryTrip.findUniqueOrThrow({
      where: { id: trip.body.id },
    });
    const statuses = await h.prisma.order.findMany({
      where: { id: { in: [...deliveredOrders, failedOrder.id] } },
      select: { id: true, status: true, paymentStatus: true },
    });

    const ok =
      finalTrip.status === 'COMPLETED' &&
      tooEarly.status === 409 &&
      statuses.filter((s) => s.status === 'DELIVERED').length === 2 &&
      statuses.filter((s) => s.status === 'CANCELLED').length === 1;

    record({
      section: SECTION,
      no: 3,
      name: 'Scenario C — رحلة بها طلبات ناجحة وطلبات فاشلة',
      expected: 'Trip COMPLETED, 2 DELIVERED + 1 CANCELLED, early completion refused',
      actual: `return=${back.status}, earlyComplete=${tooEarly.status}, complete=${complete.status}, trip=${finalTrip.status}, orders=${statuses.map((s) => `${s.status}/${s.paymentStatus}`).join(',')}`,
      ok,
    });
    expect.soft(ok).toBe(true);
  });
});
