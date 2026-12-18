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

async function managerFor(branchId: number) {
  return seedStaff(prisma, 'BRANCH_MANAGER', {
    branchId,
    permissions: [PERMISSIONS.VIEW_ORDERS, PERMISSIONS.MANAGE_ORDERS],
  });
}

describe('E2E orders: lifecycle', () => {
  it('moves PENDING to PREPARING to READY_FOR_DELIVERY with events', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await managerFor(setup.branchId);

    const preparing = await http
      .patch(`/orders/${order.id}/prepare`)
      .set(bearer(manager.token))
      .expect(200);

    expect(preparing.body.status).toBe('PREPARING');
    expect(preparing.body.preparedById).toBe(manager.id);

    const ready = await http
      .patch(`/orders/${order.id}/ready`)
      .set(bearer(manager.token))
      .expect(200);

    expect(ready.body.status).toBe('READY_FOR_DELIVERY');

    const events = await prisma.orderEvent.findMany({
      where: { orderId: order.id },
      orderBy: { id: 'asc' },
      select: { type: true, fromValue: true, toValue: true },
    });

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ toValue: 'PENDING' });
    expect(events[1]).toMatchObject({
      fromValue: 'PENDING',
      toValue: 'PREPARING',
    });
    expect(events[2]).toMatchObject({
      fromValue: 'PREPARING',
      toValue: 'READY_FOR_DELIVERY',
    });
  });

  it('rejects a second prepare on the same order', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await managerFor(setup.branchId);

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);

    const duplicate = await http
      .patch(`/orders/${order.id}/prepare`)
      .set(bearer(manager.token));

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.message).toBe('Only PENDING orders can start preparation');
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(2);
  });

  it('rejects marking ready before preparation started', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const manager = await managerFor(setup.branchId);

    const response = await http
      .patch(`/orders/${order.id}/ready`)
      .set(bearer(manager.token));

    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Only PREPARING orders can be marked as ready');

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { status: true },
    });

    expect(stored.status).toBe('PENDING');
  });

  it('rejects transitions on an order from another branch', async () => {
    const setupA = await seedDeliverySetup(prisma);
    const setupB = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setupA);
    const managerB = await managerFor(setupB.branchId);

    const response = await http
      .patch(`/orders/${order.id}/prepare`)
      .set(bearer(managerB.token));

    expect(response.status).toBe(404);

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { status: true },
    });

    expect(stored.status).toBe('PENDING');
  });

  it('returns 404 for an unknown order id', async () => {
    const setup = await seedDeliverySetup(prisma);
    const manager = await managerFor(setup.branchId);

    await http.get('/orders/999999').set(bearer(manager.token)).expect(404);
    await http.patch('/orders/999999/prepare').set(bearer(manager.token)).expect(404);
  });
});

describe('E2E orders: listing and detail', () => {
  it('lists orders with pagination metadata and filters by status', async () => {
    const setup = await seedDeliverySetup(prisma);
    const first = await placeOrder(ctx.app, setup);
    await placeOrder(ctx.app, setup);
    const manager = await managerFor(setup.branchId);

    const page = await http
      .get('/orders?page=1&limit=1')
      .set(bearer(manager.token))
      .expect(200);

    expect(page.body.data).toHaveLength(1);
    expect(page.body.meta).toMatchObject({ page: 1, limit: 1, total: 2 });

    await http
      .patch(`/orders/${first.id}/prepare`)
      .set(bearer(manager.token))
      .expect(200);

    const preparing = await http
      .get('/orders?status=PREPARING')
      .set(bearer(manager.token))
      .expect(200);

    expect(preparing.body.data).toHaveLength(1);
    expect(preparing.body.data[0].id).toBe(first.id);

    const pending = await http
      .get('/orders?status=PENDING')
      .set(bearer(manager.token))
      .expect(200);

    expect(pending.body.data).toHaveLength(1);
  });

  it('returns order detail with items, allocations and branch', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup, { quantity: 2 });
    const manager = await managerFor(setup.branchId);

    const response = await http
      .get(`/orders/${order.id}`)
      .set(bearer(manager.token))
      .expect(200);

    expect(response.body.id).toBe(order.id);
    expect(response.body.branch.id).toBe(setup.branchId);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].quantity).toBe(2);
    expect(response.body.items[0].allocations).toHaveLength(1);
    expect(response.body.user.id).toBe(setup.customer.id);
  });

  it('rejects an invalid status filter value', async () => {
    const setup = await seedDeliverySetup(prisma);
    const manager = await managerFor(setup.branchId);

    const response = await http
      .get('/orders?status=NOT_A_STATUS')
      .set(bearer(manager.token));

    expect(response.status).toBe(400);
  });

  it('rejects a limit above the maximum', async () => {
    const setup = await seedDeliverySetup(prisma);
    const manager = await managerFor(setup.branchId);

    const response = await http
      .get('/orders?limit=1000')
      .set(bearer(manager.token));

    expect(response.status).toBe(400);
  });

  it('returns an empty page for a branch with no orders', async () => {
    const setup = await seedDeliverySetup(prisma);
    const manager = await managerFor(setup.branchId);

    const response = await http.get('/orders').set(bearer(manager.token)).expect(200);

    expect(response.body.data).toHaveLength(0);
    expect(response.body.meta.total).toBe(0);
  });
});

describe('E2E orders: customer isolation', () => {
  it('keeps customer orders invisible to other customers through staff endpoints', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup);
    const other = await seedCustomer(prisma, { zoneId: setup.zoneId });

    const response = await http.get(`/orders/${order.id}`).set(bearer(other.token));

    expect(response.status).toBe(403);
  });
});
