/**
 * Role and permission matrix for every delivery endpoint, including the fix checks.
 *
 * Composed from the delivery test plan sections §16, §21.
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
let matrixDriverToken = '';

beforeAll(async () => {
  h = await createHarness();
});

afterAll(async () => {
  for (const section of ['16', '21']) {
    const s = summary(section);
    // eslint-disable-next-line no-console
    console.log(
      `SUMMARY §${section}: ${s.passed}/${s.total} passed, ${s.failed} failed`,
    );
  }

  dump('permissions');
  await h.close();
});

// ── §16 ------------------------------------------------------------
describe('§16 permissions-matrix', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);

    const matrixDriver = await newDriver(h, base.branch1Id);
    matrixDriverToken = matrixDriver.token;
  });
  const S16 = '16';
  let matrixDriverToken = '';



  const api = () => request(h.http());

  type Role = 'customer' | 'employee' | 'driver' | 'manager' | 'admin';

  const ROLES: Role[] = ['customer', 'employee', 'driver', 'manager', 'admin'];

  type Ctx = {
    call: (token: string) => Promise<{ status: number; body: unknown }>;
    driverToken?: string;
  };

  async function startedTripState() {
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

    return { driver, order, tripId: created.body.id as number };
  }

  async function deliveredState() {
    const state = await startedTripState();
    const order = await h.prisma.order.findUniqueOrThrow({
      where: { id: state.order.id },
    });
    const sent = outbox.otps
      .filter((o) => o.orderNumber === order.orderNumber)
      .pop();

    const confirmed = await api()
      .patch(`/delivery/orders/${state.order.id}/confirm`)
      .set('Authorization', `Bearer ${state.driver.token}`)
      .send({ otp: sent!.otp });

    if (confirmed.status !== 200) {
      throw new Error(`confirm failed: ${confirmed.status}`);
    }

    return state;
  }

  async function returningState() {
    const state = await deliveredState();
    await api()
      .patch(`/delivery/orders/${state.order.id}/collect-cash`)
      .set('Authorization', `Bearer ${state.driver.token}`);
    await api()
      .patch(`/delivery/trips/${state.tripId}/return`)
      .set('Authorization', `Bearer ${state.driver.token}`);
    return state;
  }

  const OPERATIONS: {
    key: string;
    name: string;
    prepare: () => Promise<Ctx>;
    expected: Record<Role, number>;
  }[] = [
    {
      key: 'zone.create',
      name: 'إدارة Zones (إنشاء)',
      prepare: async () => ({
        call: (token) =>
          api()
            .post('/delivery/zones')
            .set('Authorization', `Bearer ${token}`)
            .send({
              governorate: `Gov-${Date.now()}-${Math.random()}`,
              city: 'City',
              name: 'Zone',
            }),
      }),
      expected: {
        customer: 403,
        employee: 403,
        driver: 403,
        manager: 403,
        admin: 201,
      },
    },
    {
      key: 'zone.update',
      name: 'إدارة Zones (تعديل)',
      prepare: async () => {
        const zone = await h.createZone({
          governorate: `Gov-${Date.now()}-${Math.random()}`,
          city: 'City',
          name: 'Zone',
        });
        return {
          call: (token) =>
            api()
              .patch(`/delivery/zones/${zone.id}`)
              .set('Authorization', `Bearer ${token}`)
              .send({ name: `Zone ${Date.now()}` }),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 403,
        manager: 403,
        admin: 200,
      },
    },
    {
      key: 'address.create',
      name: 'إدارة عناوينه',
      prepare: async () => ({
        call: (token) =>
          api()
            .post('/delivery/addresses')
            .set('Authorization', `Bearer ${token}`)
            .send({
              zoneId: base.zoneId,
              street: `Street ${Date.now()}`,
              buildingNumber: '1',
              latitude: 30.5,
              longitude: 31.0,
            }),
      }),
      expected: {
        customer: 201,
        employee: 201,
        driver: 201,
        manager: 201,
        admin: 201,
      },
    },
    {
      key: 'trip.create',
      name: 'إنشاء Trip',
      prepare: async () => {
        const driver = await newDriver(h, base.branch1Id);
        const order = await makeReadyOrder(h, { base });
        return {
          call: (token) =>
            api()
              .post('/delivery/trips')
              .set('Authorization', `Bearer ${token}`)
              .send({
                branchId: base.branch1Id,
                driverId: driver.user.id,
                orderIds: [order.id],
              }),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 403,
        manager: 201,
        admin: 201,
      },
    },
    {
      key: 'trip.start',
      name: 'بدء Trip',
      prepare: async () => {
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
        return {
          driverToken: driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/trips/${created.body.id}/start`)
              .set('Authorization', `Bearer ${token}`),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 200,
        manager: 403,
        admin: 403,
      },
    },
    {
      key: 'confirm',
      name: 'Confirm Delivery',
      prepare: async () => {
        const state = await startedTripState();
        const order = await h.prisma.order.findUniqueOrThrow({
          where: { id: state.order.id },
        });
        const sent = outbox.otps
          .filter((o) => o.orderNumber === order.orderNumber)
          .pop();
        return {
          driverToken: state.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/orders/${state.order.id}/confirm`)
              .set('Authorization', `Bearer ${token}`)
              .send({ otp: sent!.otp }),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 200,
        manager: 403,
        admin: 403,
      },
    },
    {
      key: 'fail',
      name: 'Fail Delivery',
      prepare: async () => {
        const state = await startedTripState();
        return {
          driverToken: state.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/orders/${state.order.id}/fail`)
              .set('Authorization', `Bearer ${token}`)
              .send({ reason: 'CUSTOMER_ABSENT' }),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 200,
        manager: 403,
        admin: 403,
      },
    },
    {
      key: 'receive',
      name: 'Receive Returns',
      prepare: async () => {
        const f = await failedReturnedTrip(h, base);
        return {
          driverToken: f.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/orders/${f.orderId}/receive-return`)
              .set('Authorization', `Bearer ${token}`),
        };
      },
      expected: {
        customer: 403,
        employee: 200,
        driver: 403,
        manager: 200,
        admin: 403,
      },
    },
    {
      key: 'inspect',
      name: 'Inspect Returns',
      prepare: async () => {
        const f = await failedReturnedTrip(h, base);
        await api()
          .patch(`/delivery/orders/${f.orderId}/receive-return`)
          .set('Authorization', `Bearer ${base.employeeAToken}`);
        const allocations = await h.prisma.orderItemAllocation.findMany({
          where: { orderItem: { orderId: f.orderId } },
        });
        return {
          driverToken: f.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/orders/${f.orderId}/inspect-return`)
              .set('Authorization', `Bearer ${token}`)
              .send({
                items: allocations.map((a) => ({
                  allocationId: a.id,
                  damagedQuantity: 0,
                })),
              }),
        };
      },
      expected: {
        customer: 403,
        employee: 200,
        driver: 403,
        manager: 200,
        admin: 403,
      },
    },
    {
      key: 'collect',
      name: 'Collect Cash',
      prepare: async () => {
        const state = await deliveredState();
        return {
          driverToken: state.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/orders/${state.order.id}/collect-cash`)
              .set('Authorization', `Bearer ${token}`),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 200,
        manager: 403,
        admin: 403,
      },
    },
    {
      key: 'complete',
      name: 'Complete Trip',
      prepare: async () => {
        const state = await returningState();
        return {
          driverToken: state.driver.token,
          call: (token) =>
            api()
              .patch(`/delivery/trips/${state.tripId}/complete`)
              .set('Authorization', `Bearer ${token}`),
        };
      },
      expected: {
        customer: 403,
        employee: 403,
        driver: 200,
        manager: 403,
        admin: 403,
      },
    },
  ];

  const roleToken = (role: Role) =>
    ({
      customer: base.customerAToken,
      employee: base.employeeAToken,
      manager: base.managerAToken,
      admin: base.adminToken,
      driver: '',
    })[role];
  describe('§16 Roles and Permissions', () => {
    for (const op of OPERATIONS) {
      it(`${op.name} — matrix`, async () => {
        const observed: Record<Role, number> = {} as Record<Role, number>;
        const mismatches: string[] = [];

        for (const role of ROLES) {
          const ctx = await op.prepare();
          const token =
            role === 'driver'
              ? (ctx.driverToken ?? matrixDriverToken)
              : roleToken(role);
          const res = await ctx.call(token);
          observed[role] = res.status;

          if (res.status !== op.expected[role]) {
            mismatches.push(
              `${role}: expected ${op.expected[role]}, got ${res.status} ${describeBody(res.body)}`,
            );
          }
        }

        record({
          section: S16,
          no: OPERATIONS.indexOf(op) + 1,
          name: op.name,
          expected: ROLES.map((r) => `${r}=${op.expected[r]}`).join(', '),
          actual: ROLES.map((r) => `${r}=${observed[r]}`).join(', '),
          ok: mismatches.length === 0,
          detail: mismatches.join(' | '),
        });

        expect.soft(mismatches).toEqual([]);
      });
    }

    it('permission codes the code requires but the real matrix lacks', async () => {
      const fs = await import('node:fs');
      const codes = fs
        .readFileSync('/tmp/code-perms.txt', 'utf8')
        .split('\n')
        .map((c) => c.trim())
        .filter(Boolean);

      const inDb = await h.prisma.permission.findMany({ select: { code: true } });
      const dbCodes = new Set(inDb.map((p) => p.code));
      const missing = codes.filter((c) => !dbCodes.has(c));

      record({
        section: S16,
        no: 12,
        name: 'أكواد صلاحيات مستخدمة في الكود ومش موجودة في القايمة الحقيقية',
        expected: 'every @Permissions code exists as a Permission row',
        actual: missing.length ? `missing: ${missing.join(', ')}` : 'none missing',
        ok: missing.length === 0,
      });
      expect.soft(missing).toEqual([]);
    });
  });
});

// ── §21 ------------------------------------------------------------
describe('§21 permission-fixes', () => {
  beforeAll(async () => {
    await h.truncateAll();
    await h.seedRbac();
    base = await buildBase(h);
  });
  const S21 = '21';
  const api = () => request(h.http());
  describe('§21 permission fix checks', () => {
    it('createTrip works for a role holding MANAGE_DELIVERY', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const res = await api()
        .post('/delivery/trips')
        .set('Authorization', `Bearer ${base.managerAToken}`)
        .send({
          branchId: base.branch1Id,
          driverId: driver.user.id,
          orderIds: [order.id],
        });

      record({
        section: S21,
        no: 1,
        name: 'إنشاء Trip بـMANAGE_DELIVERY (Branch Manager)',
        expected: '201 PLANNED',
        actual: `${res.status} status=${res.body?.status} ${describeBody(res.body)}`,
        ok: res.status === 201 && res.body?.status === 'PLANNED',
      });
      expect.soft(res.status).toBe(201);
    });

    it('createTrip is refused without MANAGE_DELIVERY', async () => {
      const driver = await newDriver(h, base.branch1Id);
      const order = await makeReadyOrder(h, { base });

      const employee = await api()
        .post('/delivery/trips')
        .set('Authorization', `Bearer ${base.employeeAToken}`)
        .send({
          branchId: base.branch1Id,
          driverId: driver.user.id,
          orderIds: [order.id],
        });

      const customer = await api()
        .post('/delivery/trips')
        .set('Authorization', `Bearer ${base.customerAToken}`)
        .send({
          branchId: base.branch1Id,
          driverId: driver.user.id,
          orderIds: [order.id],
        });

      const anonymous = await api()
        .post('/delivery/trips')
        .send({ branchId: base.branch1Id, driverId: driver.user.id, orderIds: [order.id] });

      record({
        section: S21,
        no: 2,
        name: 'منع إنشاء Trip بدون MANAGE_DELIVERY',
        expected: 'employee 403, customer 403, anonymous 401',
        actual: `employee=${employee.status}, customer=${customer.status}, anonymous=${anonymous.status}`,
        ok:
          employee.status === 403 &&
          customer.status === 403 &&
          anonymous.status === 401,
      });
      expect.soft(employee.status).toBe(403);
    });

    it('driver operations still work with only a session', async () => {
      const f = await failedReturnedTrip(h, base);

      record({
        section: S21,
        no: 3,
        name: 'عمليات السواق اشتغلت من غير DELIVERY_CONFIRM',
        expected: 'start + fail + return all 200 for the trip owner',
        actual: `tripId=${f.tripId} reached RETURNING without a permission row`,
        ok: !!f.tripId,
      });
      expect.soft(f.tripId).toBeTruthy();
    });

    it('the driver cannot receive their own returned delivery', async () => {
      const f = await failedReturnedTrip(h, base);

      const res = await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${f.driver.token}`);

      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: f.orderId },
      });

      record({
        section: S21,
        no: 4,
        name: 'السواق ممنوع يستلم مرتجعه',
        expected: "403 'The delivery driver cannot receive their own returned delivery'",
        actual: `${res.status} ${describeBody(res.body)}, delivery=${delivery.status}`,
        ok:
          res.status === 403 &&
          delivery.status === 'FAILED',
      });
      expect.soft(res.status).toBe(403);
    });

    it('the driver cannot inspect their own returned delivery', async () => {
      const f = await failedReturnedTrip(h, base);

      // A branch employee receives it first, so the driver reaches the new check.
      const received = await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);

      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });

      const res = await api()
        .patch(`/delivery/orders/${f.orderId}/inspect-return`)
        .set('Authorization', `Bearer ${f.driver.token}`)
        .send({
          items: allocations.map((a) => ({
            allocationId: a.id,
            damagedQuantity: 0,
          })),
        });

      const after = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });

      record({
        section: S21,
        no: 5,
        name: 'السواق ممنوع يفحص مرتجعه',
        expected: "403 'The delivery driver cannot inspect their own returned delivery'",
        actual: `receive=${received.status}, inspect=${res.status} ${describeBody(res.body)}, allocations=${after.map((a) => a.status).join(',')}`,
        ok:
          received.status === 200 &&
          res.status === 403 &&
          after.every((a) => a.status === 'RESERVED'),
      });
      expect.soft(res.status).toBe(403);
    });

    it('an employee holding PROCESS_DELIVERY_RETURNS can receive and inspect', async () => {
      const f = await failedReturnedTrip(h, base);

      const received = await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`);

      const allocations = await h.prisma.orderItemAllocation.findMany({
        where: { orderItem: { orderId: f.orderId } },
      });

      const inspected = await api()
        .patch(`/delivery/orders/${f.orderId}/inspect-return`)
        .set('Authorization', `Bearer ${base.employeeAToken}`)
        .send({
          items: allocations.map((a) => ({
            allocationId: a.id,
            damagedQuantity: 0,
          })),
        });

      const delivery = await h.prisma.delivery.findUniqueOrThrow({
        where: { orderId: f.orderId },
      });

      record({
        section: S21,
        no: 6,
        name: 'EMPLOYEE عنده PROCESS_DELIVERY_RETURNS يستلم ويفحص',
        expected: 'receive 200, inspect 200, delivery RETURNED then inspected',
        actual: `receive=${received.status}, inspect=${inspected.status}, delivery=${delivery.status}, returnReceivedBy=${delivery.returnReceivedById}`,
        ok: received.status === 200 && inspected.status === 200,
      });
      expect.soft(received.status).toBe(200);
      expect.soft(inspected.status).toBe(200);
    });

    it('a branch manager holding PROCESS_DELIVERY_RETURNS can receive', async () => {
      const f = await failedReturnedTrip(h, base);

      const res = await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.managerAToken}`);

      record({
        section: S21,
        no: 7,
        name: 'BRANCH_MANAGER عنده PROCESS_DELIVERY_RETURNS يستلم',
        expected: '200',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 200,
      });
      expect.soft(res.status).toBe(200);
    });

    it('a customer without PROCESS_DELIVERY_RETURNS is refused', async () => {
      const f = await failedReturnedTrip(h, base);

      const res = await api()
        .patch(`/delivery/orders/${f.orderId}/receive-return`)
        .set('Authorization', `Bearer ${base.customerAToken}`);

      record({
        section: S21,
        no: 8,
        name: 'CUSTOMER ممنوع من استلام المرتجعات',
        expected: '403',
        actual: `${res.status} ${describeBody(res.body)}`,
        ok: res.status === 403,
      });
      expect.soft(res.status).toBe(403);
    });

    it('revoking PROCESS_DELIVERY_RETURNS closes receive/inspect', async () => {
      await h.revokePermission('EMPLOYEE', 'PROCESS_DELIVERY_RETURNS');

      let status = 0;
      let body: unknown;
      try {
        const f = await failedReturnedTrip(h, base);
        const res = await api()
          .patch(`/delivery/orders/${f.orderId}/receive-return`)
          .set('Authorization', `Bearer ${base.employeeAToken}`);
        status = res.status;
        body = res.body;
      } finally {
        await h.grantPermission('EMPLOYEE', 'PROCESS_DELIVERY_RETURNS');
      }

      record({
        section: S21,
        no: 9,
        name: 'سحب PROCESS_DELIVERY_RETURNS بيقفل الاستلام',
        expected: '403',
        actual: `${status} ${describeBody(body)}`,
        ok: status === 403,
      });
      expect.soft(status).toBe(403);
    });
  });
});
