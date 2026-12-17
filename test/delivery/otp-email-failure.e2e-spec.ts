/**
 * §22 OTP e-mail delivery failures (plan case 8.15 follow-up).
 *
 * The trip must start even when the mailer fails after the commit; the failure
 * is logged with trip id, order id and reason, and the response is unchanged.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness, emailStub, outbox } from './harness.js';
import { buildBase, makeReadyOrder, newDriver, Base } from './fixture.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '22';
const NAME = 'otp-email-failure';

let h: Harness;
let base: Base;

beforeAll(async () => {
  h = await createHarness();
  await h.truncateAll();
  await h.seedRbac();
  base = await buildBase(h);
});

afterAll(async () => {
  emailStub.failAll = false;
  const s = summary(SECTION);
  // eslint-disable-next-line no-console
  console.log(
    `SUMMARY §${SECTION}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
  );
  dump(NAME);
  await h.close();
});

const api = () => request(h.http());

async function tripFor(driverId: number, orderIds: number[]) {
  return api()
    .post('/delivery/trips')
    .set('Authorization', `Bearer ${base.managerAToken}`)
    .send({ branchId: base.branch1Id, driverId, orderIds });
}

describe('§22 OTP e-mail failures', () => {
  it('starts the trip even when the OTP e-mail fails', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await tripFor(driver.user.id, [order.id]);

    emailStub.failAll = true;
    let res: { status: number; body: unknown };
    try {
      res = await api()
        .patch(`/delivery/trips/${created.body.id}/start`)
        .set('Authorization', `Bearer ${driver.token}`);
    } finally {
      emailStub.failAll = false;
    }

    const trip = await h.prisma.deliveryTrip.findUniqueOrThrow({
      where: { id: created.body.id },
    });
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: order.id },
    });

    record({
      section: SECTION,
      no: 1,
      name: 'فشل إرسال إيميل الـOTP لا يمنع بدء الرحلة',
      expected:
        '200, trip IN_PROGRESS, delivery PICKED_UP, OTP stored, otpEmailFailures has the order',
      actual: `${res.status} ${describeBody(res.body)}, trip=${trip.status}, delivery=${delivery.status}, otpHash=${delivery.otpHash ? 'set' : 'null'}, failures=${JSON.stringify((res.body as any).otpEmailFailures ?? null)}`,
      ok:
        res.status === 200 &&
        trip.status === 'IN_PROGRESS' &&
        delivery.status === 'PICKED_UP' &&
        !!delivery.otpHash &&
        Array.isArray((res.body as any).otpEmailFailures) &&
        (res.body as any).otpEmailFailures.length === 1 &&
        (res.body as any).otpEmailFailures[0].orderId === order.id,
    });
    expect.soft(res.status).toBe(200);
  });

  it('keeps the response shape unchanged on mailer failure', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await tripFor(driver.user.id, [order.id]);

    emailStub.failAll = true;
    let res: { status: number; body: any };
    try {
      res = await api()
        .patch(`/delivery/trips/${created.body.id}/start`)
        .set('Authorization', `Bearer ${driver.token}`);
    } finally {
      emailStub.failAll = false;
    }

    const body = res.body ?? {};

    record({
      section: SECTION,
      no: 2,
      name: 'شكل الـresponse زي ما هو + حقل الأخطاء',
      expected:
        'trip object with id, status, deliveries, plus otpEmailFailures [{ orderId, orderNumber }]',
      actual: `keys=${Object.keys(body).join(',')}, status=${body.status}, deliveries=${body.deliveries?.length ?? 'n/a'}, failures=${JSON.stringify(body.otpEmailFailures ?? null)}`,
      ok:
        body.id === created.body.id &&
        body.status === 'IN_PROGRESS' &&
        Array.isArray(body.deliveries) &&
        body.deliveries.length === 1 &&
        Array.isArray(body.otpEmailFailures) &&
        body.otpEmailFailures.length === 1 &&
        body.otpEmailFailures[0].orderId === order.id &&
        typeof body.otpEmailFailures[0].orderNumber === 'string',
    });
    expect.soft(body.status).toBe('IN_PROGRESS');
  });

  it('never exposes otpHash in the startTrip response', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const order = await makeReadyOrder(h, { base });
    const created = await tripFor(driver.user.id, [order.id]);

    const res = await api()
      .patch(`/delivery/trips/${created.body.id}/start`)
      .set('Authorization', `Bearer ${driver.token}`);

    const deliveries = (res.body as any).deliveries ?? [];
    const leaked = deliveries.some((d: any) => 'otpHash' in d);

    record({
      section: SECTION,
      no: 4,
      name: 'otpHash مش ظاهر في رد startTrip',
      expected: 'deliveries[0] has no otpHash key',
      actual: `${res.status}, keys=${Object.keys(deliveries[0] ?? {}).join(',')}`,
      ok: res.status === 200 && deliveries.length === 1 && !leaked,
    });
    expect.soft(leaked).toBe(false);
  });

  it('one failing recipient does not stop the other OTP e-mails', async () => {
    const driver = await newDriver(h, base.branch1Id);
    const first = await makeReadyOrder(h, {
      base,
      userId: base.customerAId,
    });
    const second = await makeReadyOrder(h, {
      base,
      userId: base.customerBId,
    });

    const created = await tripFor(driver.user.id, [first.id, second.id]);
    const customerA = await h.prisma.user.findUniqueOrThrow({
      where: { id: base.customerAId },
    });

    outbox.clear();
    emailStub.failWhen = (email) => email === customerA.email;
    let res: { status: number; body: any };
    try {
      res = await api()
        .patch(`/delivery/trips/${created.body.id}/start`)
        .set('Authorization', `Bearer ${driver.token}`);
    } finally {
      emailStub.failAll = false;
    }

    const delivered = outbox.otps.length;
    const orders = await h.prisma.order.findMany({
      where: { id: { in: [first.id, second.id] } },
    });

    record({
      section: SECTION,
      no: 3,
      name: 'عميل واحد فشل إيميله والتاني وصله',
      expected:
        'trip starts, exactly one OTP e-mail sent, both orders OUT_FOR_DELIVERY, one failure reported',
      actual: `${res.status}, emailsSent=${delivered}, orders=${orders.map((o) => o.status).join(',')}, failures=${JSON.stringify((res.body as any).otpEmailFailures ?? null)}`,
      ok:
        res.status === 200 &&
        delivered === 1 &&
        orders.every((o) => o.status === 'OUT_FOR_DELIVERY') &&
        (res.body as any).otpEmailFailures?.length === 1 &&
        (res.body as any).otpEmailFailures[0].orderId === first.id,
    });
    expect.soft(delivered).toBe(1);
  });
});
