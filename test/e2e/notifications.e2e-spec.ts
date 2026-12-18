import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import {
  PERMISSIONS,
  seedCustomer,
  seedDeliverySetup,
  seedStaff,
} from './support/fixtures.js';
import { httpFor, placeOrder } from './support/orders.js';
import { uniqueSuffix } from '../integration/support/factories.js';

const prisma = createClient();

let ctx: TestApplication;
let http: ReturnType<typeof httpFor>;

beforeAll(async () => {
  ctx = await createTestApplication();
  http = httpFor(ctx.app);
});

afterAll(async () => {
  await ctx.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

async function listFor(token: string, query = '') {
  return http.get(`/notifications${query}`).set(bearer(token));
}

describe('E2E notifications: order placement fan-out', () => {
  it('notifies the customer and the branch staff who manage orders', async () => {
    const setup = await seedDeliverySetup(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    const order = await placeOrder(ctx.app, setup);

    const customerRows = await prisma.notification.findMany({
      where: { userId: setup.customer.id },
    });

    expect(customerRows).toHaveLength(1);
    expect(customerRows[0]).toMatchObject({
      type: 'ORDER_CREATED',
      orderId: order.id,
      isRead: false,
    });
    expect(customerRows[0].body).toContain(order.orderNumber);

    const staffRows = await prisma.notification.findMany({
      where: { userId: staff.id },
    });

    expect(staffRows).toHaveLength(1);
    expect(staffRows[0].type).toBe('ORDER_CREATED');
    expect(staffRows[0].body).toBe('Order ' + order.orderNumber + ' was placed at your branch.');
  });

  it('does not notify staff of another branch', async () => {
    const setup = await seedDeliverySetup(prisma);
    const otherSetup = await seedDeliverySetup(prisma);
    const otherStaff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: otherSetup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await placeOrder(ctx.app, setup);

    expect(
      await prisma.notification.count({ where: { userId: otherStaff.id } }),
    ).toBe(0);
  });

  it('notifies a company owner without claiming the branch is theirs', async () => {
    const setup = await seedDeliverySetup(prisma);
    const owner = await seedStaff(prisma, 'COMPANY_OWNER', {
      assignBranch: false,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    const order = await placeOrder(ctx.app, setup);

    const rows = await prisma.notification.findMany({ where: { userId: owner.id } });

    expect(rows).toHaveLength(1);
    expect(rows[0].body).toBe(`Order ${order.orderNumber} was placed at ${setup.branchName}.`);
    expect(rows[0].body).not.toContain('your branch');
  });

  it('does not notify staff who lack order management permissions', async () => {
    const setup = await seedDeliverySetup(prisma);
    const cashier = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_PURCHASES],
    });

    await placeOrder(ctx.app, setup);

    expect(await prisma.notification.count({ where: { userId: cashier.id } })).toBe(0);
  });

  it('notifies the customer on preparation and readiness', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);
    await http.patch(`/orders/${order.id}/ready`).set(bearer(manager.token)).expect(200);

    const types = await prisma.notification.findMany({
      where: { userId: setup.customer.id },
      orderBy: { id: 'asc' },
      select: { type: true },
    });

    expect(types.map((row) => row.type)).toEqual([
      'ORDER_CREATED',
      'ORDER_PREPARING',
      'ORDER_READY',
    ]);
  });

  it('creates no notification when checkout fails', async () => {
    const setup = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    await prisma.inventory.update({
      where: { id: setup.stock.inventoryId },
      data: { quantity: 0 },
    });

    const failed = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.notification.count()).toBe(0);
  });

  it('does not duplicate notifications when a checkout key is replayed', async () => {
    const setup = await seedDeliverySetup(prisma);
    const key = `key-${uniqueSuffix()}`;

    const first = await placeOrder(ctx.app, setup, { idempotencyKey: key });
    const second = await placeOrder(ctx.app, setup, { idempotencyKey: key });

    expect(second.id).toBe(first.id);
    expect(
      await prisma.notification.count({ where: { userId: setup.customer.id } }),
    ).toBe(1);
  });
});

describe('E2E notifications: reading', () => {
  it('returns only the caller notifications, newest first', async () => {
    const setup = await seedDeliverySetup(prisma);
    const other = await seedCustomer(prisma, { zoneId: setup.zoneId });
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);

    const mine = await listFor(setup.customer.token);

    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(2);
    expect(mine.body.data[0].type).toBe('ORDER_PREPARING');
    expect(mine.body.data[1].type).toBe('ORDER_CREATED');
    expect(mine.body.meta.total).toBe(2);
    expect(mine.body.meta.unreadCount).toBe(2);

    const theirs = await listFor(other.token);

    expect(theirs.body.data).toHaveLength(0);
    expect(theirs.body.meta.total).toBe(0);
  });

  it('paginates and reports total pages', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);

    const page = await listFor(setup.customer.token, '?page=2&limit=1');

    expect(page.body.data).toHaveLength(1);
    expect(page.body.data[0].type).toBe('ORDER_CREATED');
    expect(page.body.meta).toMatchObject({
      page: 2,
      limit: 1,
      total: 2,
      totalPages: 2,
    });
  });

  it('filters unread only and counts unread accurately', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);

    const first = await listFor(setup.customer.token);
    const target = first.body.data[1].id as number;

    await http
      .patch(`/notifications/${target}/read`)
      .set(bearer(setup.customer.token))
      .expect(200);

    const unreadOnly = await listFor(setup.customer.token, '?unreadOnly=true');

    expect(unreadOnly.body.data).toHaveLength(1);
    expect(unreadOnly.body.data[0].id).not.toBe(target);

    const count = await http
      .get('/notifications/unread-count')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(count.body).toEqual({ count: 1 });

    const stored = await prisma.notification.findUniqueOrThrow({
      where: { id: target },
      select: { isRead: true },
    });

    expect(stored.isRead).toBe(true);
  });

  it('marks every notification as read', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);

    const response = await http
      .patch('/notifications/read-all')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(response.body).toEqual({ updated: 2 });

    const remaining = await prisma.notification.count({
      where: { userId: setup.customer.id, isRead: false },
    });

    expect(remaining).toBe(0);

    const second = await http
      .patch('/notifications/read-all')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(second.body).toEqual({ updated: 0 });
  });

  it('returns an empty list and zero count for a user with no notifications', async () => {
    const customer = await seedCustomer(prisma);

    const list = await listFor(customer.token);
    expect(list.body.data).toEqual([]);
    expect(list.body.meta.total).toBe(0);

    const count = await http
      .get('/notifications/unread-count')
      .set(bearer(customer.token))
      .expect(200);

    expect(count.body).toEqual({ count: 0 });
  });

  it('rejects an unauthenticated request', async () => {
    await http.get('/notifications').expect(401);
    await http.get('/notifications/unread-count').expect(401);
    await http.patch('/notifications/read-all').expect(401);
    await http.patch('/notifications/1/read').expect(401);
  });

  it('rejects a non-numeric notification id', async () => {
    const customer = await seedCustomer(prisma);

    const response = await http
      .patch('/notifications/not-a-number/read')
      .set(bearer(customer.token));

    expect(response.status).toBe(400);
  });
});

describe('E2E notifications: cross-user protection', () => {
  it('refuses to mark another user notification as read', async () => {
    const setup = await seedDeliverySetup(prisma);
    const intruder = await seedCustomer(prisma, { zoneId: setup.zoneId });

    await placeOrder(ctx.app, setup);

    const victim = await prisma.notification.findFirstOrThrow({
      where: { userId: setup.customer.id },
      select: { id: true },
    });

    const response = await http
      .patch(`/notifications/${victim.id}/read`)
      .set(bearer(intruder.token));

    expect(response.status).toBe(404);

    const stored = await prisma.notification.findUniqueOrThrow({
      where: { id: victim.id },
      select: { isRead: true },
    });

    expect(stored.isRead).toBe(false);
  });

  it('does not let read-all touch another user notifications', async () => {
    const setup = await seedDeliverySetup(prisma);
    const intruder = await seedCustomer(prisma, { zoneId: setup.zoneId });

    await placeOrder(ctx.app, setup);

    await http.patch('/notifications/read-all').set(bearer(intruder.token)).expect(200);

    const stillUnread = await prisma.notification.count({
      where: { userId: setup.customer.id, isRead: false },
    });

    expect(stillUnread).toBe(1);
  });

  it('returns 404 for an unknown notification id', async () => {
    const customer = await seedCustomer(prisma);

    await http
      .patch('/notifications/999999/read')
      .set(bearer(customer.token))
      .expect(404);
  });
});

describe('E2E notifications: content safety', () => {
  it('never stores or returns an OTP in notification content', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [
        PERMISSIONS.VIEW_ORDERS,
        PERMISSIONS.MANAGE_ORDERS,
        PERMISSIONS.MANAGE_DELIVERY,
      ],
    });

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);
    await http.patch(`/orders/${order.id}/ready`).set(bearer(manager.token)).expect(200);

    const agent = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: setup.branchId,
      permissions: [PERMISSIONS.MANAGE_DELIVERY],
    });
    await prisma.jobTitle.create({
      data: {
        name: 'DELIVERY_AGENT',
        users: { create: { userId: agent.id, isPrimary: true } },
      },
    });

    const trip = await http
      .post('/delivery/trips')
      .set(bearer(manager.token))
      .send({ branchId: setup.branchId, driverId: agent.id, orderIds: [order.id] });

    expect([201, 200]).toContain(trip.status);

    await http
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set(bearer(agent.token))
      .expect(200);

    const otp = ctx.email.latestDeliveryOtp(order.orderNumber);
    expect(otp).toMatch(/^\d{6}$/);

    const rows = await prisma.notification.findMany({
      select: { title: true, body: true },
    });

    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      expect(row.body).not.toContain(otp!);
      expect(row.title).not.toContain(otp!);
      expect(row.body).not.toMatch(/otp/i);
    }

    const response = await http
      .get('/notifications?limit=100')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain(otp!);
  });
});
