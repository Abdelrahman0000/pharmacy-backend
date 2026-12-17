/**
 * Create and start a delivery trip (POST /delivery/trips, PATCH /delivery/trips/:id/start).
 *
 * Composed from the delivery test plan sections §7, §8.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Base, buildBase, makeReadyOrder, newDriver } from './fixture.js';
import { Harness, createHarness, outbox } from './harness.js';
import { createHmac } from 'node:crypto';
import { describeBody, dump, record, summary } from './results.js';

let h: Harness;
let base: Base;

beforeAll(async () => {
  h = await createHarness();
});

afterAll(async () => {
  for (const section of ['7', '8']) {
    const s = summary(section);
    // eslint-disable-next-line no-console
    console.log(
      `SUMMARY §${section}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
    );
  }

  dump('trips');
  await h.close();
});

// ── §7 ------------------------------------------------------------
describe('§7 create-trip', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S7 = '7';
  const api = () => request(h.http());

  const createTrip = (token: string, body: unknown) =>
    api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  describe('§7 Create Delivery Trip', () => {
    it('#1 creates a valid trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      const delivery = res.body?.deliveries?.[0];
      const event = await h.prisma.orderEvent.findFirst({
        where: { orderId: order.id, type: 'DRIVER_ASSIGNED' },
      });

      record({
        section: S7,
        no: 1,
        name: 'إنشاء Trip ببيانات صحيحة',
        expected: '201 PLANNED, delivery ASSIGNED, DRIVER_ASSIGNED event',
        actual: `${res.status} status=${res.body?.status}, deliveryStatus=${delivery?.status}, stopOrder=${delivery?.stopOrder}, event=${!!event}`,
        ok:
          res.status === 201 &&
          res.body?.status === 'PLANNED' &&
          delivery?.status === 'ASSIGNED' &&
          delivery?.stopOrder === 1 &&
          !!event,
      });
      expect.soft(res.status).toBe(201);
      expect.soft(res.body?.status).toBe('PLANNED');
    });

    it('#2 rejects a trip without orders', async () => {
      const driver = await newDriver(h, base.branch1Id);

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [],
      });

      record({
        section: S7,
        no: 2,
        name: 'إنشاء Trip بدون Orders',
        expected: '400',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400,
      });
      expect.soft(res.status).toBe(400);
    });

    it('#3 missing order', async () => {
      const driver = await newDriver(h, base.branch1Id);

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [999999],
      });

      record({
        section: S7,
        no: 3,
        name: 'Order غير موجود',
        expected: '404 Not Found',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#4 order from another branch', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, {
        base,
        branchId: base.branch2Id,
      });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 4,
        name: 'Order من فرع آخر',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409 || res.status === 400 || res.status === 403,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#5 order not ready for delivery', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, {
        base,
        status: 'PENDING',
        withDelivery: false,
      });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 5,
        name: 'Order ليست جاهزة للتوصيل',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409 || res.status === 400,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#6 missing driver', async () => {
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: 999999,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 6,
        name: 'Driver غير موجود',
        expected: '404 Not Found',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#7 inactive driver', async () => {
      const driver = await newDriver(h, base.branch1Id, { isActive: false });
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 7,
        name: 'Driver غير نشط',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status >= 400 && res.status < 500,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#8 driver without the DELIVERY_AGENT job title', async () => {
      const driver = await newDriver(h, base.branch1Id, {
        jobTitle: 'NOT_A_DELIVERY_AGENT',
      });
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 8,
        name: 'Driver ليس DELIVERY_AGENT',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status >= 400 && res.status < 500,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#9 driver assigned to another branch', async () => {
      const driver = await newDriver(h, base.branch2Id);
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 9,
        name: 'Driver تابع لفرع آخر',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status >= 400 && res.status < 500,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#10 driver not on duty', async () => {
      const driver = await newDriver(h, base.branch1Id, { isOnDuty: false });
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 10,
        name: 'Driver غير On Duty',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status >= 400 && res.status < 500,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#11 order already assigned to a trip', async () => {
      const first = await newDriver(h, base.branch1Id);
      const second = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: first.user.id,
        orderIds: [order.id],
      });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: second.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 11,
        name: 'إضافة Order سبق تعيينها',
        expected: 'rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409 || res.status === 400,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#12 duplicate order id inside the same trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id, order.id],
      });

      record({
        section: S7,
        no: 12,
        name: 'إضافة Order مكررة داخل نفس Trip',
        expected: '400 validation',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 400,
      });
      expect.soft(res.status).toBe(400);
    });

    it('#13 stops above the allowed maximum', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const orders = [];
      for (let i = 0; i < 12; i++) {
        orders.push(await makeReadyOrder(h, { base }));
      }

      const res = await createTrip(base.managerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: orders.map((o) => o.id),
      });

      record({
        section: S7,
        no: 13,
        name: 'عدد Stops أكبر من الحد المسموح',
        expected: 'rejected (plan assumes a stops cap)',
        actual: `${res.status}, deliveries=${res.body?.deliveries?.length ?? 'n/a'}`,
        ok: res.status >= 400,
      });
      expect.soft(res.status).toBeGreaterThanOrEqual(400);
    });

    it('#14 role without MANAGE_BRANCHES cannot create a trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const employee = await createTrip(base.employeeAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      const customer = await createTrip(base.customerAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 14,
        name: 'إنشاء Trip بصلاحية مستخدم لا يملك TRIP_CREATE',
        expected: '403 Forbidden',
        actual: `employee=${employee.status}, customer=${customer.status}`,
        ok: employee.status === 403 && customer.status === 403,
      });
      expect.soft(employee.status).toBe(403);
      expect.soft(customer.status).toBe(403);
    });

    it('#15 employee holding MANAGE_BRANCHES but not MANAGE_DELIVERY is blocked', async () => {
      await h.grantPermission('EMPLOYEE', 'MANAGE_BRANCHES');

      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const res = await createTrip(base.employeeAToken, {
        branchId: base.branch1Id,
        driverId: driver.user.id,
        orderIds: [order.id],
      });

      record({
        section: S7,
        no: 15,
        name: 'EMPLOYEE معه MANAGE_BRANCHES ومش معه MANAGE_DELIVERY',
        expected: '403 (trip creation now needs MANAGE_DELIVERY)',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });
  });
});

// ── §8 ------------------------------------------------------------
describe('§8 start-trip', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S8 = '8';
  const api = () => request(h.http());

  const startTrip = (token: string, tripId: number | string) =>
    api()
      .patch(`/delivery/trips/${tripId}/start`)
      .set('Authorization', `Bearer ${token}`);

  async function createTripFor(driverId: number, orderIds: number[]) {
    const res = await api()
      .post('/delivery/trips')
      .set('Authorization', `Bearer ${base.managerAToken}`)
      .send({ branchId: base.branch1Id, driverId, orderIds });
    return res;
  }

  async function seedTripWithStatus(
    status: 'PLANNED' | 'IN_PROGRESS' | 'RETURNING' | 'COMPLETED' | 'CANCELLED',
    driverId: number,
    opts: { withDeliveries?: boolean } = {},
  ) {
    const trip = await h.prisma.deliveryTrip.create({
      data: {
        branchId: base.branch1Id,
        driverId,
        createdById: base.managerAId,
        status,
        startedAt: status === 'PLANNED' ? null : new Date(),
      },
    });

    if (opts.withDeliveries !== false) {
      const order = await makeReadyOrder(h, { base });
      await h.prisma.delivery.update({
        where: { orderId: order.id },
        data: { tripId: trip.id, stopOrder: 1, status: 'ASSIGNED' },
      });
      return { trip, order };
    }

    return { trip, order: null };
  }
  describe('§8 Start Trip', () => {
    let driverToken: string;
    let driverId: number;
    let orderId: number;
    let tripId: number;

    it('#1 starts a planned trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      driverToken = driver.token;
      driverId = driver.user.id;

      const order = await makeReadyOrder(h, { base });
      orderId = order.id;

      const created = await createTripFor(driverId, [order.id]);
      tripId = created.body.id;

      const res = await startTrip(driverToken, tripId);

      record({
        section: S8,
        no: 1,
        name: 'بدء Trip صحيحة',
        expected: '200 and status IN_PROGRESS',
        actual: `${res.status} status=${res.body?.status}`,
        ok: res.status === 200 && res.body?.status === 'IN_PROGRESS',
      });
      expect.soft(res.status).toBe(200);
      expect.soft(res.body?.status).toBe('IN_PROGRESS');
    });

    it('#2 trip not found', async () => {
      const res = await startTrip(driverToken, 999999);

      record({
        section: S8,
        no: 2,
        name: 'بدء Trip غير موجودة',
        expected: '404',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 404,
      });
      expect.soft(res.status).toBe(404);
    });

    it('#3 another driver cannot start my trip', async () => {
      const other = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });
      const created = await createTripFor(other.user.id, [order.id]);

      const res = await startTrip(driverToken, created.body.id);

      record({
        section: S8,
        no: 3,
        name: 'Driver ليس صاحب الرحلة',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#4 inactive driver', async () => {
      const driver = await newDriver(h, base.branch1Id, { isActive: false });
      const order = await makeReadyOrder(h, { base });
      const created = await createTripFor(driver.user.id, [order.id]);

      const res = await startTrip(driver.token, created.body.id);

      record({
        section: S8,
        no: 4,
        name: 'Driver غير نشط',
        expected: '403 Forbidden',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#5 inactive role', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });
      const created = await createTripFor(driver.user.id, [order.id]);

      const role = await h.prisma.role.findUniqueOrThrow({
        where: { name: 'EMPLOYEE' },
      });
      await h.prisma.role.update({
        where: { id: role.id },
        data: { isActive: false },
      });

      const res = await startTrip(driver.token, created.body.id);

      await h.prisma.role.update({
        where: { id: role.id },
        data: { isActive: true },
      });

      record({
        section: S8,
        no: 5,
        name: 'Role غير نشط',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#6 inactive job title', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const { trip } = await seedTripWithStatus('PLANNED', driver.user.id);

      const title = await h.prisma.jobTitle.findUniqueOrThrow({
        where: { name: 'DELIVERY_AGENT' },
      });
      await h.prisma.jobTitle.update({
        where: { id: title.id },
        data: { isActive: false },
      });

      let status = 0;
      let body: unknown;
      try {
        const res = await startTrip(driver.token, trip.id);
        status = res.status;
        body = res.body;
      } finally {
        await h.prisma.jobTitle.update({
          where: { id: title.id },
          data: { isActive: true },
        });
      }

      record({
        section: S8,
        no: 6,
        name: 'Job Title غير نشط',
        expected: '403',
        actual: `${status} ${describeBody(body)}`,
        ok: status === 403,
      });
      expect.soft(status).toBe(403);
    });

    it('#7 job title other than DELIVERY_AGENT', async () => {
      const driver = await newDriver(h, base.branch1Id, {
        jobTitle: 'NOT_A_DELIVERY_AGENT',
      });
      const { trip } = await seedTripWithStatus('PLANNED', driver.user.id);

      const res = await startTrip(driver.token, trip.id);

      record({
        section: S8,
        no: 7,
        name: 'Job Title مختلف عن DELIVERY_AGENT',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#8 driver not on duty', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const { trip } = await seedTripWithStatus('PLANNED', driver.user.id);

      await h.prisma.userBranch.updateMany({
        where: { userId: driver.user.id },
        data: { isOnDuty: false },
      });

      const res = await startTrip(driver.token, trip.id);

      record({
        section: S8,
        no: 8,
        name: 'Driver غير On Duty',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('#9 trip already started', async () => {
      const res = await startTrip(driverToken, tripId);

      record({
        section: S8,
        no: 9,
        name: 'بدء Trip بدأت بالفعل',
        expected: '409 Conflict',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#10 completed trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const { trip } = await seedTripWithStatus('COMPLETED', driver.user.id);

      const res = await startTrip(driver.token, trip.id);

      record({
        section: S8,
        no: 10,
        name: 'بدء Trip مكتملة',
        expected: '409 Conflict',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#11 cancelled trip', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const { trip } = await seedTripWithStatus('CANCELLED', driver.user.id);

      const res = await startTrip(driver.token, trip.id);

      record({
        section: S8,
        no: 11,
        name: 'بدء Trip ملغاة',
        expected: '409 Conflict',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#12 trip without deliveries', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const { trip } = await seedTripWithStatus('PLANNED', driver.user.id, {
        withDeliveries: false,
      });

      const res = await startTrip(driver.token, trip.id);

      record({
        section: S8,
        no: 12,
        name: 'بدء Trip بدون Deliveries',
        expected: '409 rejected',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 409,
      });
      expect.soft(res.status).toBe(409);
    });

    it('#13 OTP is 6 digits and e-mailed to the customer', async () => {
      const sent = outbox.otps.filter((o) => o.email.includes('customer-a'));
      const last = sent[sent.length - 1];

      const customer = await h.prisma.user.findUniqueOrThrow({
        where: { id: base.customerAId },
      });

      record({
        section: S8,
        no: 13,
        name: 'التأكد من إرسال OTP (6 أرقام) للعميل',
        expected: 'one 6-digit OTP e-mailed to the order owner',
        actual: `captured=${outbox.otps.length}, last=${last?.otp ?? 'none'}, ownerEmail=${customer.email}`,
        ok: !!last && /^\d{6}$/.test(last.otp),
      });
      expect.soft(last?.otp).toMatch(/^\d{6}$/);
    });

    it('#14 OTP is stored hashed', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId },
      });
      const sent = outbox.otps[outbox.otps.length - 1];

      const expectedHash = createHmac('sha256', process.env.DELIVERY_OTP_SECRET!)
        .update(`${orderId}:${sent.otp}`)
        .digest('hex');

      record({
        section: S8,
        no: 14,
        name: 'تخزين OTP كـ Hash وليس الرقم الأصلي',
        expected: 'otpHash = HMAC(orderId:otp), not the raw code',
        actual: `hashLen=${delivery.otpHash?.length}, equalsRaw=${delivery.otpHash === sent.otp}, matchesHmac=${delivery.otpHash === expectedHash}`,
        ok:
          delivery.otpHash !== sent.otp &&
          delivery.otpHash?.length === 64 &&
          delivery.otpHash === expectedHash,
      });
      expect.soft(delivery.otpHash).not.toBe(sent.otp);
      expect.soft(delivery.otpHash).toBe(expectedHash);
    });

    it('#15 delivery and order move to picked up / out for delivery', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId },
        include: { order: true },
      });

      record({
        section: S8,
        no: 15,
        name: 'انتقال Delivery إلى PICKED_UP والطلب إلى OUT_FOR_DELIVERY',
        expected: 'PICKED_UP + OUT_FOR_DELIVERY',
        actual: `delivery=${delivery.status}, order=${delivery.order.status}`,
        ok:
          delivery.status === 'PICKED_UP' &&
          delivery.order.status === 'OUT_FOR_DELIVERY',
      });
      expect.soft(delivery.status).toBe('PICKED_UP');
    });

    it('#16 otpAttempts starts at zero', async () => {
      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId },
      });

      record({
        section: S8,
        no: 16,
        name: 'otpAttempts يبدأ من صفر',
        expected: '0',
        actual: `${delivery.otpAttempts}`,
        ok: delivery.otpAttempts === 0,
      });
      expect.soft(delivery.otpAttempts).toBe(0);
    });
  });
});
