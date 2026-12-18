import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import {
  seedBranch,
  seedCustomer,
  seedDeliverySetup,
  seedStock,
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

function checkoutBody(setup: Awaited<ReturnType<typeof seedDeliverySetup>>) {
  return {
    addressId: setup.customer.addressId,
    service: 'STANDARD',
    recipientName: 'E2E Recipient',
    recipientPhone: '+201000000000',
  };
}

describe('E2E cart: item lifecycle', () => {
  it('creates a cart with a single item and exposes it over HTTP', async () => {
    const setup = await seedDeliverySetup(prisma);

    const added = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({
        branchId: setup.branchId,
        productId: setup.stock.productId,
        quantity: 2,
      })
      .expect(201);

    expect(added.body.quantity).toBe(2);

    const cart = await http.get('/cart').set(bearer(setup.customer.token)).expect(200);

    expect(cart.body.items).toHaveLength(1);
    expect(cart.body.items[0].quantity).toBe(2);
    expect(cart.body.branchId).toBe(setup.branchId);
    expect(await prisma.cart.count()).toBe(1);
  });

  it('upserts the quantity instead of duplicating the row', async () => {
    const setup = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    const second = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 3 })
      .expect(201);

    expect(second.body.quantity).toBe(5);
    expect(await prisma.cartItem.count()).toBe(1);
  });

  it('updates and removes an item, and clears the cart', async () => {
    const setup = await seedDeliverySetup(prisma);

    const added = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const updated = await http
      .patch(`/cart/items/${added.body.id}`)
      .set(bearer(setup.customer.token))
      .send({ quantity: 4 })
      .expect(200);

    expect(updated.body.quantity).toBe(4);

    await http
      .delete(`/cart/items/${added.body.id}`)
      .set(bearer(setup.customer.token))
      .expect(200);

    expect(await prisma.cartItem.count()).toBe(0);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    await http.delete('/cart').set(bearer(setup.customer.token)).expect(200);

    expect(await prisma.cartItem.count()).toBe(0);
  });

  it('rejects a zero quantity before touching the database', async () => {
    const setup = await seedDeliverySetup(prisma);

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 0 });

    expect(response.status).toBe(400);
    expect(await prisma.cart.count()).toBe(0);
  });

  it('rejects an inactive branch', async () => {
    const setup = await seedDeliverySetup(prisma);
    await prisma.branch.update({
      where: { id: setup.branchId },
      data: { isActive: false },
    });

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 });

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Active delivery branch not found');
  });

  it('rejects an inactive product', async () => {
    const setup = await seedDeliverySetup(prisma);
    await prisma.product.update({
      where: { id: setup.stock.productId },
      data: { isActive: false },
    });

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 });

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Active product not found');
  });

  it('rejects a product that the branch does not stock', async () => {
    const setup = await seedDeliverySetup(prisma);
    const otherBranch = await seedBranch(prisma);
    const foreignStock = await seedStock(prisma, otherBranch.branchId, { quantity: 10 });

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({
        branchId: setup.branchId,
        productId: foreignStock.productId,
        quantity: 1,
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('This product is not available in this branch');
  });

  it('refuses to mix branches in one cart', async () => {
    const setupA = await seedDeliverySetup(prisma);
    const setupB = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setupA.customer.token))
      .send({ branchId: setupA.branchId, productId: setupA.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/cart/items')
      .set(bearer(setupA.customer.token))
      .send({ branchId: setupB.branchId, productId: setupB.stock.productId, quantity: 1 });

    expect(response.status).toBe(409);
    expect(response.body.message).toBe(
      'Your cart contains items from another branch. Clear it first.',
    );
    expect(await prisma.cart.count()).toBe(1);
  });

  it('rejects a quantity above available stock', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 3 });

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 4 });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await prisma.cartItem.count()).toBe(0);
  });
});

describe('E2E checkout: happy path', () => {
  it('creates a PENDING order, reserves stock and clears the cart', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 50 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 3 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send(checkoutBody(setup))
      .expect(201);

    expect(response.body.status).toBe('PENDING');
    expect(Number(response.body.subtotal)).toBe(60);
    expect(Number(response.body.deliveryFee)).toBe(15);
    expect(Number(response.body.totalAmount)).toBe(75);
    expect(response.body.paymentMethod).toBe('CASH_ON_DELIVERY');
    expect(response.body.paymentStatus).toBe('PENDING');
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].allocations).toHaveLength(1);
    expect(response.body.items[0].allocations[0].status).toBe('RESERVED');
    expect(response.body.events).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(3);
    expect(await prisma.cartItem.count()).toBe(0);

    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: response.body.id },
      select: { userId: true, branchId: true, status: true },
    });

    expect(stored.userId).toBe(setup.customer.id);
    expect(stored.branchId).toBe(setup.branchId);
    expect(stored.status).toBe('PENDING');
  });

  it('snapshots the unit price on the order item', async () => {
    const setup = await seedDeliverySetup(prisma, { sellingPrice: '37.50' });

    const order = await placeOrder(ctx.app, setup, { quantity: 2 });

    const item = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.id },
      select: { unitPrice: true, quantity: true, totalPrice: true },
    });

    expect(Number(item.unitPrice)).toBe(37.5);
    expect(item.quantity).toBe(2);
    expect(Number(item.totalPrice)).toBe(75);

    await prisma.branchProduct.updateMany({
      where: { branchId: setup.branchId, productId: setup.stock.productId },
      data: { sellingPrice: '99.00' },
    });

    const reread = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: order.id },
      select: { unitPrice: true },
    });

    expect(Number(reread.unitPrice)).toBe(37.5);
  });
});

describe('E2E checkout: validation and negative paths', () => {
  it('requires an Idempotency-Key header', async () => {
    const setup = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .send(checkoutBody(setup));

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Idempotency-Key header is required');
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejects an empty cart', async () => {
    const setup = await seedDeliverySetup(prisma);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send(checkoutBody(setup));

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Your cart is empty');
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejects an unsupported delivery service', async () => {
    const setup = await seedDeliverySetup(prisma);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({ ...checkoutBody(setup), service: 'SUPER_EXPRESS' });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'Only STANDARD and EXPRESS services are currently supported',
    );
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejects an address owned by another customer', async () => {
    const setup = await seedDeliverySetup(prisma);
    const intruder = await seedCustomer(prisma, {
      zoneId: setup.zoneId,
      withAddress: false,
    });

    await http
      .post('/cart/items')
      .set(bearer(intruder.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(intruder.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({ ...checkoutBody(setup), addressId: setup.customer.addressId });

    expect(response.status).toBe(404);
    expect(response.body.message).toBe('Active delivery address not found');
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderItem.count()).toBe(0);
  });

  it('rejects a closed branch and leaves stock untouched', async () => {
    const setup = await seedDeliverySetup(prisma);

    await prisma.branchSchedule.updateMany({
      where: { branchId: setup.branchId },
      data: { isClosed: true },
    });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send(checkoutBody(setup));

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Branch is currently closed');
    expect(await prisma.order.count()).toBe(0);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(50);
    expect(inventory.reservedQuantity).toBe(0);
    expect(await prisma.cartItem.count()).toBe(1);
  });

  it('rejects a service the branch does not offer to that zone', async () => {
    const setup = await seedDeliverySetup(prisma, { services: ['STANDARD'] });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({ ...checkoutBody(setup), service: 'EXPRESS' });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'This branch does not provide the selected delivery service to this address',
    );
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejects checkout when stock was drained after the cart was filled', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 2 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    await prisma.inventory.update({
      where: { id: setup.stock.inventoryId },
      data: { quantity: 1 },
    });

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send(checkoutBody(setup));

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderItem.count()).toBe(0);
    expect(await prisma.orderItemAllocation.count()).toBe(0);
    expect(await prisma.cartItem.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });

    expect(inventory.reservedQuantity).toBe(0);
  });
});

describe('E2E checkout: idempotency', () => {
  it('replays the same order for a repeated key', async () => {
    const setup = await seedDeliverySetup(prisma);
    const key = `key-${uniqueSuffix()}`;

    const first = await placeOrder(ctx.app, setup, { idempotencyKey: key });
    const second = await placeOrder(ctx.app, setup, { idempotencyKey: key, quantity: 1 });

    expect(second.id).toBe(first.id);
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.orderItem.count()).toBe(1);
    expect(await prisma.orderItemAllocation.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });

    expect(inventory.reservedQuantity).toBe(1);
  });

  it('rejects a reused key with a different request body', async () => {
    const setup = await seedDeliverySetup(prisma);
    const key = `key-${uniqueSuffix()}`;

    await placeOrder(ctx.app, setup, { idempotencyKey: key });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', key)
      .send({ ...checkoutBody(setup), recipientName: 'Someone Else' });

    expect(response.status).toBe(409);
    expect(await prisma.order.count()).toBe(1);
  });

  it('creates exactly one order under concurrent identical requests', async () => {
    const setup = await seedDeliverySetup(prisma);
    const key = `key-${uniqueSuffix()}`;

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        http
          .post('/checkout')
          .set(bearer(setup.customer.token))
          .set('idempotency-key', key)
          .send(checkoutBody(setup)),
      ),
    );

    const created = attempts.filter((response) => response.status === 201);

    expect(created.length).toBeGreaterThanOrEqual(1);
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.orderItemAllocation.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });

    expect(inventory.reservedQuantity).toBe(2);
  });
});

describe('E2E checkout: concurrency safety', () => {
  it('never reserves more stock than exists across competing checkouts', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 1 });
    const rival = await seedCustomer(prisma, { zoneId: setup.zoneId });

    for (const customer of [setup.customer, rival]) {
      await http
        .post('/cart/items')
        .set(bearer(customer.token))
        .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
        .expect(201);
    }

    const attempts = await Promise.all(
      [setup.customer, rival].map((customer) =>
        http
          .post('/checkout')
          .set(bearer(customer.token))
          .set('idempotency-key', `key-${uniqueSuffix()}`)
          .send({ ...checkoutBody(setup), addressId: customer.addressId }),
      ),
    );

    const created = attempts.filter((response) => response.status === 201);
    expect(created).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.reservedQuantity).toBe(1);
    expect(inventory.reservedQuantity).toBeLessThanOrEqual(inventory.quantity);
    expect(await prisma.order.count()).toBe(1);
    expect(await prisma.orderItemAllocation.count()).toBe(1);
  });

  it('leaves no partial state when the same customer races itself', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 2 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    const attempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        http
          .post('/checkout')
          .set(bearer(setup.customer.token))
          .set('idempotency-key', `key-${uniqueSuffix()}`)
          .send(checkoutBody(setup)),
      ),
    );

    const created = attempts.filter((response) => response.status === 201);
    expect(created).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });

    expect(inventory.reservedQuantity).toBe(2);
    expect(await prisma.order.count()).toBe(1);
  });
});
