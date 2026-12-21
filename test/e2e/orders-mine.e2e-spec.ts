import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import { seedCustomer, seedDeliverySetup } from './support/fixtures.js';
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

describe('E2E orders/mine: a customer reads their own orders', () => {
  it('lists only the orders that belong to the caller', async () => {
    const setup = await seedDeliverySetup(prisma);
    const otherCustomer = await seedCustomer(prisma, { zoneId: setup.zoneId });

    const mine = await placeOrder(ctx.app, setup);
    const theirs = await placeOrder(ctx.app, {
      ...setup,
      customer: otherCustomer,
    });

    const response = await http
      .get('/orders/mine')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(response.body.meta).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({
      id: mine.id,
      orderNumber: mine.orderNumber,
      status: 'PENDING',
    });
    expect(
      response.body.data.map((order: { id: number }) => order.id),
    ).not.toContain(theirs.id);
    expect(response.body.data[0]).not.toHaveProperty('user');
  });

  it('paginates the caller orders newest first', async () => {
    const setup = await seedDeliverySetup(prisma);
    const first = await placeOrder(ctx.app, setup);
    const second = await placeOrder(ctx.app, setup);

    const page = await http
      .get('/orders/mine?page=1&limit=1')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(page.body.meta).toMatchObject({
      total: 2,
      page: 1,
      limit: 1,
      totalPages: 2,
    });
    expect(page.body.data).toHaveLength(1);
    expect(page.body.data[0].id).toBe(second.id);

    const next = await http
      .get('/orders/mine?page=2&limit=1')
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(next.body.data[0].id).toBe(first.id);
  });

  it('opens one of the caller orders and hides another customer order', async () => {
    const setup = await seedDeliverySetup(prisma);
    const otherCustomer = await seedCustomer(prisma, { zoneId: setup.zoneId });

    const mine = await placeOrder(ctx.app, setup);
    const theirs = await placeOrder(ctx.app, {
      ...setup,
      customer: otherCustomer,
    });

    const detail = await http
      .get(`/orders/mine/${mine.id}`)
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(detail.body).toMatchObject({
      id: mine.id,
      orderNumber: mine.orderNumber,
    });
    expect(detail.body.items).toHaveLength(1);
    expect(detail.body.branch).toMatchObject({ id: setup.branchId });

    await http
      .get(`/orders/mine/${theirs.id}`)
      .set(bearer(setup.customer.token))
      .expect(404);
  });

  it('rejects an anonymous caller', async () => {
    await http.get('/orders/mine').expect(401);
    await http.get('/orders/mine/1').expect(401);
  });

  it('does not expose the staff listing to a customer', async () => {
    const setup = await seedDeliverySetup(prisma);
    await placeOrder(ctx.app, setup);

    await http.get('/orders').set(bearer(setup.customer.token)).expect(403);
  });
});
