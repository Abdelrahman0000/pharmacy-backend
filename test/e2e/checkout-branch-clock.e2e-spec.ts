import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import { seedDeliverySetup } from './support/fixtures.js';
import { httpFor } from './support/orders.js';
import { cairoClockAt } from '../integration/support/clock.js';

const prisma = createClient();

beforeEach(async () => {
  await resetDatabase(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function placeCheckout(now: () => Date) {
  const ctx = await createTestApplication({ now });
  const http = httpFor(ctx.app);

  try {
    const setup = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({
        branchId: setup.branchId,
        productId: setup.stock.productId,
        quantity: 1,
      })
      .expect(201);

    return await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `clock-${Date.now()}-${Math.random()}`)
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'Clock Regression',
        recipientPhone: '+201000000000',
      });
  } finally {
    await ctx.close();
  }
}

describe('E2E checkout: the branch closing rule does not depend on the run time', () => {
  it('accepts the order when the branch is open with a full delivery window', async () => {
    const response = await placeCheckout(cairoClockAt(10, 0).now);

    expect(response.status).toBe(201);
    expect(response.body.id).toBeGreaterThan(0);
    expect(await prisma.order.count()).toBe(1);
  });

  it('accepts the order just after midnight', async () => {
    const response = await placeCheckout(cairoClockAt(0, 15).now);

    expect(response.status).toBe(201);
    expect(await prisma.order.count()).toBe(1);
  });

  it('still refuses the order when too little time remains before closing', async () => {
    const response = await placeCheckout(cairoClockAt(23, 45).now);

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'Not enough time remaining before branch closing',
    );
    expect(await prisma.order.count()).toBe(0);
  });
});
