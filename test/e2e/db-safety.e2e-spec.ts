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

describe('E2E safety: checkout idempotency', () => {
  it('returns the same order for a repeated idempotency key', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });
    const key = `key-${uniqueSuffix()}`;

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    const payload = {
      addressId: setup.customer.addressId,
      service: 'STANDARD',
      recipientName: 'E2E Recipient',
      recipientPhone: '+201000000000',
    };

    const first = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', key)
      .send(payload)
      .expect(201);

    const second = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', key)
      .send(payload);

    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    expect(await prisma.order.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });
    expect(inventory.quantity).toBe(10);
    expect(inventory.reservedQuantity).toBe(2);
  });

  it('requires the idempotency key header', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Idempotency-Key header is required');
    expect(await prisma.order.count()).toBe(0);
  });

  it('rejects an over-long idempotency key', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', 'x'.repeat(300))
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Idempotency-Key is too long');
  });

  it('rejects a different payload reusing the same key', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });
    const key = `key-${uniqueSuffix()}`;

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 2 })
      .expect(201);

    await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', key)
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      })
      .expect(201);

    const conflict = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', key)
      .send({
        addressId: setup.customer.addressId,
        service: 'EXPRESS',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(conflict.status).toBe(409);
    expect(await prisma.order.count()).toBe(1);
  });

  it('isolates idempotency keys per customer', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });
    const key = `shared-${uniqueSuffix()}`;

    const other = await seedDeliverySetup(prisma, { quantity: 10 });

    const first = await placeOrder(ctx.app, setup, { quantity: 1, idempotencyKey: key });
    const second = await placeOrder(ctx.app, other, { quantity: 1, idempotencyKey: key });

    expect(first.id).not.toBe(second.id);
    expect(await prisma.order.count()).toBe(2);
  });
});

describe('E2E safety: concurrent checkouts', () => {
  it('never oversells the last unit', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 1 });
    const rival = await seedCustomer(prisma, { zoneId: setup.zoneId });
    const rivalSetup = {
      branchId: setup.branchId,
      customer: rival,
      stock: setup.stock,
    };

    const results = await Promise.allSettled([
      placeOrder(ctx.app, setup, { quantity: 1 }),
      placeOrder(ctx.app, rivalSetup, { quantity: 1 }),
    ]);

    const fulfilled = results.filter((result) => result.status === 'fulfilled');

    expect(fulfilled).toHaveLength(1);
    expect(await prisma.order.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(1);
    expect(inventory.reservedQuantity).toBe(1);
    expect(inventory.reservedQuantity).toBeLessThanOrEqual(inventory.quantity);
  });

  it('keeps the reservation consistent across parallel carts on the same product', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 3 });
    const rival = await seedCustomer(prisma, { zoneId: setup.zoneId });
    const rivalSetup = {
      branchId: setup.branchId,
      customer: rival,
      stock: setup.stock,
    };

    await Promise.allSettled([
      placeOrder(ctx.app, setup, { quantity: 2 }),
      placeOrder(ctx.app, rivalSetup, { quantity: 2 }),
    ]);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    const allocated = await prisma.orderItemAllocation.aggregate({
      _sum: { quantity: true },
    });

    expect(inventory.reservedQuantity).toBe(allocated._sum.quantity ?? 0);
    expect(inventory.reservedQuantity).toBeLessThanOrEqual(inventory.quantity);
    expect(inventory.quantity).toBe(3);
  });
});

describe('E2E safety: concurrent stock approvals', () => {
  it('applies a stock-in request exactly once under parallel approvals', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5 });
    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [
        PERMISSIONS.CREATE_STOCK_IN_REQUEST,
        PERMISSIONS.APPROVE_STOCK_REQUESTS,
      ],
    });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(manager.token))
      .send({ branchId: setup.branchId, batchId: setup.stock.batchId, quantity: 4 })
      .expect(201);

    const responses = await Promise.all([
      http
        .post(`/inventory/requests/${created.body.id}/approve`)
        .set(bearer(manager.token)),
      http
        .post(`/inventory/requests/${created.body.id}/approve`)
        .set(bearer(manager.token)),
      http
        .post(`/inventory/requests/${created.body.id}/approve`)
        .set(bearer(manager.token)),
    ]);

    const successes = responses.filter((response) => response.status < 300);

    expect(successes).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(9);

    const movements = await prisma.stockMovement.count({
      where: { inventoryId: setup.stock.inventoryId, type: 'STOCK_IN' },
    });
    expect(movements).toBe(1);
  });
});

describe('E2E safety: concurrent delivery confirmation', () => {
  it('creates exactly one sale when two confirmations race', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5 });
    const order = await placeOrder(ctx.app, setup);

    const manager = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [
        PERMISSIONS.VIEW_ORDERS,
        PERMISSIONS.MANAGE_ORDERS,
        PERMISSIONS.MANAGE_DELIVERY,
      ],
    });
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

    await http.patch(`/orders/${order.id}/prepare`).set(bearer(manager.token)).expect(200);
    await http.patch(`/orders/${order.id}/ready`).set(bearer(manager.token)).expect(200);

    const trip = await http
      .post('/delivery/trips')
      .set(bearer(manager.token))
      .send({ branchId: setup.branchId, driverId: agent.id, orderIds: [order.id] })
      .expect(201);

    await http
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set(bearer(agent.token))
      .expect(200);

    const otp = ctx.email.latestDeliveryOtp(order.orderNumber);

    const responses = await Promise.all([
      http
        .patch(`/delivery/orders/${order.id}/confirm`)
        .set(bearer(agent.token))
        .send({ otp }),
      http
        .patch(`/delivery/orders/${order.id}/confirm`)
        .set(bearer(agent.token))
        .send({ otp }),
    ]);

    expect(responses.filter((response) => response.status < 300)).toHaveLength(1);
    expect(await prisma.sales.count()).toBe(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(4);
    expect(inventory.reservedQuantity).toBe(0);
  });
});

describe('E2E safety: database invariants', () => {
  it('exposes no customer cancellation endpoint and keeps the reservation', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 2 });
    const order = await placeOrder(ctx.app, setup, { quantity: 2 });

    await http
      .delete(`/orders/${order.id}`)
      .set(bearer(setup.customer.token))
      .expect(404);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true, reservedQuantity: true },
    });

    expect(inventory.quantity).toBe(2);
    expect(inventory.reservedQuantity).toBe(2);

    const allocation = await prisma.orderItemAllocation.findFirstOrThrow({
      where: { orderItem: { orderId: order.id } },
      select: { status: true },
    });
    expect(allocation.status).toBe('RESERVED');
  });

  it('enforces one inventory row per branch and batch', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5 });

    await expect(
      prisma.inventory.create({
        data: {
          branchId: setup.branchId,
          batchId: setup.stock.batchId,
          quantity: 1,
          reservedQuantity: 0,
        },
      }),
    ).rejects.toThrow();
  });

  it('enforces a unique invoice number per order', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5 });

    await prisma.sales.create({
      data: {
        branchId: setup.branchId,
        orderId: null,
        invoiceNumber: 'INV-DUPLICATE',
        status: 'COMPLETED',
      },
    });

    await expect(
      prisma.sales.create({
        data: {
          branchId: setup.branchId,
          invoiceNumber: 'INV-DUPLICATE',
          status: 'COMPLETED',
        },
      }),
    ).rejects.toThrow();
  });

  it('keeps stock movements append-only and consistent with inventory', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5 });
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [
        PERMISSIONS.CREATE_STOCK_IN_REQUEST,
        PERMISSIONS.APPROVE_STOCK_REQUESTS,
      ],
    });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: setup.branchId, batchId: setup.stock.batchId, quantity: 3 })
      .expect(201);

    await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token))
      .expect(201);

    const movements = await prisma.stockMovement.findMany({
      where: { inventoryId: setup.stock.inventoryId },
      orderBy: { id: 'asc' },
      select: { quantityBefore: true, quantityAfter: true, quantity: true },
    });

    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      quantityBefore: 5,
      quantityAfter: 8,
      quantity: 3,
    });

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(movements[0].quantityAfter);
  });

  it('rolls back the whole checkout when a later item cannot be allocated', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10 });
    const scarce = await seedStock(prisma, setup.branchId, { quantity: 5 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(201);

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: scarce.productId, quantity: 1 })
      .expect(201);

    // Drained after the cart was filled, so the failure happens inside checkout
    // after the first item has already been allocated.
    await prisma.inventory.update({
      where: { id: scarce.inventoryId },
      data: { quantity: 0 },
    });

    const response = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/Insufficient online stock/);
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderItem.count()).toBe(0);
    expect(await prisma.orderItemAllocation.count()).toBe(0);
    expect(await prisma.cartItem.count()).toBe(2);

    const allocated = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });

    expect(allocated.reservedQuantity).toBe(0);
  });
});
