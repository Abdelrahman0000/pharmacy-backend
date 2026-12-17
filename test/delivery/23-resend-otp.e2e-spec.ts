/**
 * §23 Resend delivery OTP.
 * Endpoint: PATCH /delivery/orders/:orderId/resend-otp
 *
 * The driver re-sends the OTP when the customer never received it. The attempt
 * counter must survive a resend so the five-try limit cannot be bypassed.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';

import { createHarness, Harness, emailStub, outbox } from './harness.js';
import { buildBase, makeReadyOrder, newDriver, Base } from './fixture.js';
import { record, dump, describeBody, summary } from './results.js';

const SECTION = '23';
const NAME = 'resend-otp';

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

const resend = (token: string, orderId: number | string) =>
  api()
    .patch(`/delivery/orders/${orderId}/resend-otp`)
    .set('Authorization', `Bearer ${token}`);

const confirm = (token: string, orderId: number, otp: string) =>
  api()
    .patch(`/delivery/orders/${orderId}/confirm`)
    .set('Authorization', `Bearer ${token}`)
    .send({ otp });

/** Moves the cooldown stamp into the past so a resend is allowed. */
async function ageSentAt(orderId: number, seconds = 61) {
  await h.prisma.delivery.update({
    where: { orderId },
    data: { otpSentAt: new Date(Date.now() - seconds * 1000) },
  });
}

type Fresh = {
  driverId: number;
  driverToken: string;
  orderId: number;
  tripId: number;
  otp: string;
};

async function freshStartedTrip(
  opts: { driverOpts?: Record<string, unknown> } = {},
): Promise<Fresh> {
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
    throw new Error(
      `start failed: ${started.status} ${describeBody(started.body)}`,
    );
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

describe('§23 Resend delivery OTP', () => {
  it('#1 resend rotates the hash and returns 200', async () => {
    const trip = await freshStartedTrip();
    const before = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    // A resend must not wipe the attempts already spent.
    await h.prisma.delivery.update({
      where: { orderId: trip.orderId },
      data: { otpAttempts: 3 },
    });
    await ageSentAt(trip.orderId);

    const res = await resend(trip.driverToken, trip.orderId);

    const after = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });
    const sent = outbox.otps[outbox.otps.length - 1];
    const event = await h.prisma.orderEvent.findFirst({
      where: { orderId: trip.orderId, type: 'OTP_RESENT' },
    });

    record({
      section: SECTION,
      no: 1,
      name: 'إعادة الإرسال تنجح ويتبدّل الـHash',
      expected: '200, new otpHash, new e-mail, otpAttempts stays 3, OTP_RESENT event',
      actual: `${res.status} ${describeBody(res.body)}, hashChanged=${after.otpHash !== before.otpHash}, emailed=${sent?.email ?? 'none'}, attempts=${after.otpAttempts}, event=${event?.type ?? 'none'}`,
      ok:
        res.status === 200 &&
        after.otpHash !== before.otpHash &&
        !!sent &&
        sent.otp !== trip.otp &&
        after.otpAttempts === 3 &&
        event?.type === 'OTP_RESENT',
    });
    expect.soft(res.status).toBe(200);
  });

  it('#2 old OTP is rejected and the new one confirms', async () => {
    const trip = await freshStartedTrip();

    await ageSentAt(trip.orderId);
    const resent = await resend(trip.driverToken, trip.orderId);
    const sent = outbox.otps[outbox.otps.length - 1];

    const stale = await confirm(trip.driverToken, trip.orderId, trip.otp);
    const fresh = await confirm(trip.driverToken, trip.orderId, sent.otp);

    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 2,
      name: 'الكود القديم مرفوض والجديد يأكد التسليم',
      expected: 'resend 200, old OTP 401, new OTP 200, delivery DELIVERED',
      actual: `resend=${resent.status}, old=${stale.status} ${describeBody(stale.body)}, new=${fresh.status}, delivery=${delivery.status}`,
      ok:
        resent.status === 200 &&
        stale.status === 401 &&
        fresh.status === 200 &&
        delivery.status === 'DELIVERED',
    });
    expect.soft(fresh.status).toBe(200);
  });

  it('#3 resend after the attempt limit is 409', async () => {
    const trip = await freshStartedTrip();

    for (let i = 0; i < 5; i++) {
      await confirm(trip.driverToken, trip.orderId, '000000');
    }

    const res = await resend(trip.driverToken, trip.orderId);
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 3,
      name: 'إعادة الإرسال بعد القفل',
      expected: '409 Conflict, otpHash stays null',
      actual: `${res.status} ${describeBody(res.body)}, attempts=${delivery.otpAttempts}, hash=${delivery.otpHash ? 'set' : 'null'}`,
      ok:
        res.status === 409 &&
        delivery.otpHash === null &&
        delivery.otpAttempts >= 5,
    });
    expect.soft(res.status).toBe(409);
  });

  it('#4 another driver cannot resend', async () => {
    const trip = await freshStartedTrip();
    const other = await newDriver(h, base.branch1Id);

    const res = await resend(other.token, trip.orderId);
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 4,
      name: 'سائق تاني مش صاحب الرحلة',
      expected: '403 Forbidden, hash unchanged',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 403 && delivery.otpHash !== null,
    });
    expect.soft(res.status).toBe(403);
  });

  it('#5 delivered or failed delivery is 409', async () => {
    const delivered = await freshStartedTrip();
    await confirm(delivered.driverToken, delivered.orderId, delivered.otp);
    const onDelivered = await resend(delivered.driverToken, delivered.orderId);

    const failed = await freshStartedTrip();
    const failRes = await api()
      .patch(`/delivery/orders/${failed.orderId}/fail`)
      .set('Authorization', `Bearer ${failed.driverToken}`)
      .send({ reason: 'CUSTOMER_ABSENT' });
    const onFailed = await resend(failed.driverToken, failed.orderId);

    record({
      section: SECTION,
      no: 5,
      name: 'طلب اتسلّم أو فشل',
      expected: '409 for both',
      actual: `delivered=${onDelivered.status} ${describeBody(onDelivered.body)}, failed: fail=${failRes.status}, resend=${onFailed.status} ${describeBody(onFailed.body)}`,
      ok: onDelivered.status === 409 && onFailed.status === 409,
    });
    expect.soft(onDelivered.status).toBe(409);
  });

  it('#6 mailer failure returns 503', async () => {
    const trip = await freshStartedTrip();

    await ageSentAt(trip.orderId);
    emailStub.failAll = true;
    let res: { status: number; body: unknown };
    try {
      res = await resend(trip.driverToken, trip.orderId);
    } finally {
      emailStub.failAll = false;
    }

    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 6,
      name: 'فشل الإرسال في إعادة الإرسال',
      expected: '503 Service Unavailable, new hash already committed',
      actual: `${res.status} ${describeBody(res.body)}`,
      ok: res.status === 503 && delivery.otpHash !== null,
    });
    expect.soft(res.status).toBe(503);
  });

  it('#12 after a 503 the previous code is dead and a try is counted', async () => {
    const trip = await freshStartedTrip();
    await ageSentAt(trip.orderId);

    emailStub.failAll = true;
    let failed: { status: number; body: any };
    try {
      failed = await resend(trip.driverToken, trip.orderId);
    } finally {
      emailStub.failAll = false;
    }

    const stale = await confirm(trip.driverToken, trip.orderId, trip.otp);
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 12,
      name: 'بعد ٥٠٣ الكود القديم بيموت والمحاولة بتتحسب',
      expected:
        '503 with the new message, old OTP 401, otpAttempts incremented',
      actual: `${failed.status} "${failed.body?.message}", old=${stale.status} ${describeBody(stale.body)}, attempts=${delivery.otpAttempts}`,
      ok:
        failed.status === 503 &&
        String(failed.body?.message).includes('previous code is no longer valid') &&
        stale.status === 401 &&
        delivery.otpAttempts === 1,
    });
    expect.soft(stale.status).toBe(401);
  });

  it('#8 a second resend inside the cooldown is 429', async () => {
    const trip = await freshStartedTrip();
    await ageSentAt(trip.orderId);

    outbox.clear();
    const first = await resend(trip.driverToken, trip.orderId);
    const second = await resend(trip.driverToken, trip.orderId);

    record({
      section: SECTION,
      no: 8,
      name: 'إعادة إرسال مرتين ورا بعض',
      expected: '200 then 429, only one e-mail',
      actual: `first=${first.status}, second=${second.status} ${describeBody(second.body)}, emails=${outbox.otps.length}`,
      ok:
        first.status === 200 &&
        second.status === 429 &&
        outbox.otps.length === 1,
    });
    expect.soft(second.status).toBe(429);
  });

  it('#9 a resend after the cooldown passes is 200', async () => {
    const trip = await freshStartedTrip();
    await ageSentAt(trip.orderId);

    const first = await resend(trip.driverToken, trip.orderId);
    await ageSentAt(trip.orderId, 61);
    const second = await resend(trip.driverToken, trip.orderId);

    record({
      section: SECTION,
      no: 9,
      name: 'بعد ٦١ ثانية الإرسال يعدّي',
      expected: '200, 200',
      actual: `${first.status}, ${second.status}`,
      ok: first.status === 200 && second.status === 200,
    });
    expect.soft(second.status).toBe(200);
  });

  it('#10 a failed send lets the driver retry immediately', async () => {
    const trip = await freshStartedTrip();
    await ageSentAt(trip.orderId);

    emailStub.failAll = true;
    let failed: { status: number };
    try {
      failed = await resend(trip.driverToken, trip.orderId);
    } finally {
      emailStub.failAll = false;
    }

    const retry = await resend(trip.driverToken, trip.orderId);
    const delivery = await h.prisma.delivery.findUniqueOrThrow({
      where: { orderId: trip.orderId },
    });

    record({
      section: SECTION,
      no: 10,
      name: 'بعد ٥٠٣ إعادة فورية تنجح',
      expected: '503 then 200, otpSentAt stamped again',
      actual: `first=${failed.status}, retry=${retry.status}, otpSentAt=${delivery.otpSentAt ? 'set' : 'null'}`,
      ok: failed.status === 503 && retry.status === 200 && !!delivery.otpSentAt,
    });
    expect.soft(retry.status).toBe(200);
  });

  it('#11 two concurrent resends: one wins, one e-mail', async () => {
    const trip = await freshStartedTrip();
    await ageSentAt(trip.orderId);
    outbox.clear();

    const [a, b] = await Promise.all([
      resend(trip.driverToken, trip.orderId),
      resend(trip.driverToken, trip.orderId),
    ]);

    const statuses = [a.status, b.status].sort();
    const eventCount = await h.prisma.orderEvent.count({
      where: { orderId: trip.orderId, type: 'OTP_RESENT' },
    });

    record({
      section: SECTION,
      no: 11,
      name: 'طلبتين متزامنين',
      expected: 'one 200 and one 429, one e-mail, one OTP_RESENT event',
      actual: `statuses=${statuses.join('/')}, emails=${outbox.otps.length}, events=${eventCount}`,
      ok:
        statuses[0] === 200 &&
        statuses[1] === 429 &&
        outbox.otps.length === 1 &&
        eventCount === 1,
    });
    expect.soft(outbox.otps.length).toBe(1);
  });

  it('#7 guard rails: no token, customer, order without delivery', async () => {
    const trip = await freshStartedTrip();

    const anonymous = await api().patch(
      `/delivery/orders/${trip.orderId}/resend-otp`,
    );
    const customer = await resend(base.customerAToken, trip.orderId);
    const missing = await resend(trip.driverToken, 999999);

    record({
      section: SECTION,
      no: 7,
      name: 'من غير توكن / عميل / طلب مش موجود',
      expected: '401, 403, 404',
      actual: `anonymous=${anonymous.status}, customer=${customer.status}, missing=${missing.status}`,
      ok:
        anonymous.status === 401 &&
        customer.status === 403 &&
        missing.status === 404,
    });
    expect.soft(missing.status).toBe(404);
  });
});
