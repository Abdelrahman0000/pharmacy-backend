import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import {
  PERMISSIONS,
  seedBranch,
  seedCustomer,
  seedCart,
  seedDeliverySetup,
  seedStaff,
  seedStock,
} from './support/fixtures.js';
import { httpFor, placeOrder } from './support/orders.js';
import {
  cairoDateString,
  createBatch,
  createBranchProduct,
  daysFromNow,
  uniqueSuffix,
} from '../integration/support/factories.js';

const prisma = createClient();

function cairoDateIn(days: number): string {
  return cairoDateString(new Date(Date.now() + days * 86_400_000));
}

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

async function inventoryStaff(branchId: number) {
  return seedStaff(prisma, 'BRANCH_MANAGER', {
    branchId,
    permissions: [
      PERMISSIONS.VIEW_ORDERS,
      PERMISSIONS.MANAGE_ORDERS,
      PERMISSIONS.CREATE_STOCK_IN_REQUEST,
      PERMISSIONS.CREATE_STOCK_OUT_REQUEST,
      PERMISSIONS.VIEW_STOCK_REQUESTS,
      PERMISSIONS.APPROVE_STOCK_REQUESTS,
      PERMISSIONS.REJECT_STOCK_REQUESTS,
      PERMISSIONS.TRANSFER_STOCK,
      PERMISSIONS.VIEW_INVENTORY_MOVEMENTS,
      PERMISSIONS.VIEW_BATCHES,
      PERMISSIONS.MANAGE_BATCHES,
    ],
  });
}

describe('E2E inventory: batches', () => {
  it('lists batches and reads one by id', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const list = await http.get('/batches').set(bearer(staff.token)).expect(200);
    const rows = Array.isArray(list.body) ? list.body : list.body.data;

    expect(rows.length).toBeGreaterThanOrEqual(1);

    const one = await http
      .get(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .expect(200);

    expect(one.body.id).toBe(stock.batchId);
  });

  it('denies batch updates to a branch manager even with the permission', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: cairoDateIn(720) });

    expect(response.status).toBe(403);
    expect(response.body.message).toBe('You are not allowed to manage batches');
  });

  it('updates a batch expiry date as a multi-branch manager', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_BATCHES, PERMISSIONS.MANAGE_BATCHES],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: cairoDateIn(720) });

    expect(response.status).toBe(200);

    const stored = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    expect(stored.expiryDate.getTime()).toBeGreaterThan(Date.now());
  });

  it('stores a date-only expiry as Cairo midnight', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_BATCHES, PERMISSIONS.MANAGE_BATCHES],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: '2027-01-15' });

    expect(response.status).toBe(200);

    const stored = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    expect(stored.expiryDate.toISOString()).toBe('2027-01-14T22:00:00.000Z');
  });

  it('rejects an ISO timestamp expiry with 400 instead of crashing', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_BATCHES, PERMISSIONS.MANAGE_BATCHES],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });
    const before = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: '2027-12-17T00:00:00.000Z' });

    expect(response.status).toBe(400);

    const after = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    expect(after.expiryDate.getTime()).toBe(before.expiryDate.getTime());
  });

  it('rejects an unparseable expiry with 400', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_BATCHES, PERMISSIONS.MANAGE_BATCHES],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: '15/01/2027' });

    expect(response.status).toBe(400);
  });

  it('rejects an impossible calendar date with 400', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_BATCHES, PERMISSIONS.MANAGE_BATCHES],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });
    const before = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    const response = await http
      .put(`/batches/${stock.batchId}`)
      .set(bearer(staff.token))
      .send({ expiryDate: '2027-02-31' });

    expect(response.status).toBe(400);

    const after = await prisma.batch.findUniqueOrThrow({
      where: { id: stock.batchId },
      select: { expiryDate: true },
    });

    expect(after.expiryDate.getTime()).toBe(before.expiryDate.getTime());
  });

  it('rejects an ISO timestamp expiry on a new stock-in batch with 400', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        productId: stock.productId,
        batchNumber: `NEW-${uniqueSuffix()}`,
        expiryDate: '2027-12-17T00:00:00.000Z',
        quantity: 5,
      });

    expect(response.status).toBe(400);
    expect(await prisma.stockRequest.count()).toBe(0);
  });

  it('rejects an impossible calendar date on a new stock-in batch with 400', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        productId: stock.productId,
        batchNumber: `NEW-${uniqueSuffix()}`,
        expiryDate: '2027-02-31',
        quantity: 5,
      });

    expect(response.status).toBe(400);
    expect(await prisma.stockRequest.count()).toBe(0);
  });

  it('rejects an ISO timestamp movement filter with 400', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);

    const response = await http
      .get('/inventory/movements?startDate=2027-01-01T00:00:00.000Z')
      .set(bearer(staff.token));

    expect(response.status).toBe(400);
  });

  it('rejects an unknown batch id', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);

    await http.get('/batches/999999').set(bearer(staff.token)).expect(404);
  });

  it('requires the batch viewing permission', async () => {
    const branch = await seedBranch(prisma);
    const cashier = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http.get('/batches').set(bearer(cashier.token)).expect(403);
  });
});

describe('E2E inventory: FEFO allocation', () => {
  it('consumes the nearest-expiry batch first', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 5, expiryInDays: 60 });

    const laterBatch = await createBatch(prisma, setup.stock.productId, {
      expiryDate: daysFromNow(400),
    });
    await prisma.inventory.create({
      data: {
        branchId: setup.branchId,
        batchId: laterBatch.id,
        quantity: 10,
        reservedQuantity: 0,
      },
    });

    const order = await placeOrder(ctx.app, setup, { quantity: 8 });

    const allocations = await prisma.orderItemAllocation.findMany({
      where: { orderItem: { orderId: order.id } },
      orderBy: { id: 'asc' },
      select: { quantity: true, inventory: { select: { batchId: true } } },
    });

    expect(allocations).toHaveLength(2);
    expect(allocations[0]).toMatchObject({ quantity: 5 });
    expect(allocations[0].inventory.batchId).toBe(setup.stock.batchId);
    expect(allocations[1]).toMatchObject({ quantity: 3 });
    expect(allocations[1].inventory.batchId).toBe(laterBatch.id);

    const nearExpiry = await prisma.inventory.findUniqueOrThrow({
      where: { id: setup.stock.inventoryId },
      select: { reservedQuantity: true },
    });
    expect(nearExpiry.reservedQuantity).toBe(5);

    const later = await prisma.inventory.findUniqueOrThrow({
      where: { branchId_batchId: { branchId: setup.branchId, batchId: laterBatch.id } },
      select: { reservedQuantity: true },
    });
    expect(later.reservedQuantity).toBe(3);
  });

  it('never allocates from an expired batch', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 20, expiryInDays: -5 });

    const response = await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Only 0 units are available');
    expect(await prisma.cartItem.count()).toBe(0);
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderItemAllocation.count()).toBe(0);
  });

  it('refuses a batch that expires inside the safety window in the cart', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10, expiryInDays: 1 });

    await http
      .post('/cart/items')
      .set(bearer(setup.customer.token))
      .send({ branchId: setup.branchId, productId: setup.stock.productId, quantity: 1 })
      .expect(400);

    expect(await prisma.cartItem.count()).toBe(0);
  });

  it('skips a batch that expires inside the safety window at checkout', async () => {
    const setup = await seedDeliverySetup(prisma, { quantity: 10, expiryInDays: 1 });

    await seedCart(
      prisma,
      setup.customer.id,
      setup.branchId,
      setup.stock.productId,
      1,
    );

    const checkout = await http
      .post('/checkout')
      .set(bearer(setup.customer.token))
      .set('idempotency-key', `key-${uniqueSuffix()}`)
      .send({
        addressId: setup.customer.addressId,
        service: 'STANDARD',
        recipientName: 'E2E Recipient',
        recipientPhone: '+201000000000',
      });

    expect(checkout.status).toBe(400);
    expect(await prisma.orderItemAllocation.count()).toBe(0);
  });
});

describe('E2E inventory: stock requests', () => {
  it('creates a stock-in request for an existing batch without changing stock', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 4 });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 6 })
      .expect(201);

    expect(created.body.status).toBe('PENDING');
    expect(created.body.type).toBe('STOCK_IN');

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(4);
  });

  it('applies a stock-in request on approval and records a movement', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 4 });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 6 })
      .expect(201);

    const approved = await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token))
      .expect(201);

    expect(approved.body.request.status).toBe('APPROVED');

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(10);

    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { inventoryId: stock.inventoryId },
      select: { type: true, quantity: true, quantityBefore: true, quantityAfter: true },
    });
    expect(movement).toMatchObject({
      type: 'STOCK_IN',
      quantity: 6,
      quantityBefore: 4,
      quantityAfter: 10,
    });
  });

  it('refuses to approve the same request twice', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 4 });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 6 })
      .expect(201);

    await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token))
      .expect(201);

    const again = await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token));

    expect(again.status).toBe(409);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(10);
  });

  it('rejects a stock-in request with a reason and keeps stock unchanged', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 4 });

    const created = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 6 })
      .expect(201);

    const rejected = await http
      .post(`/inventory/requests/${created.body.id}/reject`)
      .set(bearer(staff.token))
      .send({ reason: 'Counted incorrectly' })
      .expect(201);

    expect(rejected.body.status ?? rejected.body.request?.status).toBe('REJECTED');

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(4);
  });

  it('rejects a stock-in request that mixes batchId with new batch fields', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 4 });

    const response = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        batchId: stock.batchId,
        productId: stock.productId,
        batchNumber: 'X',
        expiryDate: daysFromNow(100),
        quantity: 1,
      });

    expect(response.status).toBe(400);
    expect(await prisma.stockRequest.count()).toBe(0);
  });

  it('rejects a stock-in request for a batch the branch does not stock', async () => {
    const branch = await seedBranch(prisma);
    const otherBranch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const foreign = await seedStock(prisma, otherBranch.branchId, { quantity: 4 });

    const response = await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: foreign.batchId, quantity: 1 });

    expect(response.status).toBe(400);
    expect(await prisma.stockRequest.count()).toBe(0);
  });

  it('rejects a stock-out request above the unreserved quantity', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 2 });

    const created = await http
      .post('/inventory/stock-out')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 5 })
      .expect(201);

    const approved = await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token));

    expect(approved.status).toBe(400);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(2);
  });

  it('applies a stock-out request on approval', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 10 });

    const created = await http
      .post('/inventory/stock-out')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 4 })
      .expect(201);

    await http
      .post(`/inventory/requests/${created.body.id}/approve`)
      .set(bearer(staff.token))
      .expect(201);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(6);
  });

  it('lists requests with filters and pagination', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 10 });

    await http
      .post('/inventory/stock-in')
      .set(bearer(staff.token))
      .send({ branchId: branch.branchId, batchId: stock.batchId, quantity: 1 })
      .expect(201);

    const list = await http
      .get(`/inventory/requests?branchId=${branch.branchId}&status=PENDING`)
      .set(bearer(staff.token))
      .expect(200);

    expect(list.body.data).toHaveLength(1);
    expect(list.body.pagination.total).toBe(1);

    const otherBranch = await seedBranch(prisma);
    await http
      .get(`/inventory/requests?branchId=${otherBranch.branchId}`)
      .set(bearer(staff.token))
      .expect(403);
  });

  it('denies a customer any inventory access', async () => {
    const customer = await seedCustomer(prisma);

    await http.get('/inventory/requests').set(bearer(customer.token)).expect(403);
    await http.get('/inventory/movements').set(bearer(customer.token)).expect(403);
    await http
      .post('/inventory/stock-in')
      .set(bearer(customer.token))
      .send({ branchId: 1, batchId: 1, quantity: 1 })
      .expect(403);
  });
});

describe('E2E inventory: transfers', () => {
  it('moves stock between branches and writes both movements', async () => {
    const source = await seedBranch(prisma);
    const destination = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: source.branchId,
      permissions: [PERMISSIONS.TRANSFER_STOCK],
    });
    await prisma.userBranch.create({
      data: { userId: staff.id, branchId: destination.branchId, isOnDuty: true },
    });
    const stock = await seedStock(prisma, source.branchId, { quantity: 10 });

    await createBranchProduct(prisma, destination.branchId, stock.productId, {
      sellingPrice: '20.00',
      isAvailable: true,
    });
    await prisma.inventory.create({
      data: {
        branchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 0,
        reservedQuantity: 0,
      },
    });

    const response = await http
      .post('/inventory/transfer')
      .set(bearer(staff.token))
      .send({
        sourceBranchId: source.branchId,
        destinationBranchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 4,
      });

    expect(response.status).toBe(201);

    const sourceInventory = await prisma.inventory.findUniqueOrThrow({
      where: { branchId_batchId: { branchId: source.branchId, batchId: stock.batchId } },
      select: { quantity: true },
    });
    expect(sourceInventory.quantity).toBe(6);

    const destinationInventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: destination.branchId, batchId: stock.batchId },
      },
      select: { quantity: true },
    });
    expect(destinationInventory.quantity).toBe(4);

    const movements = await prisma.stockMovement.findMany({
      where: { type: { in: ['TRANSFER_OUT', 'TRANSFER_IN'] } },
      select: { type: true, quantity: true },
    });
    expect(movements).toHaveLength(2);
    expect(movements.map((movement) => movement.type).sort()).toEqual([
      'TRANSFER_IN',
      'TRANSFER_OUT',
    ]);
  });

  it('refuses to transfer more than the unreserved quantity', async () => {
    const source = await seedBranch(prisma);
    const destination = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'MULTI_BRANCH_MANAGER', {
      branchId: source.branchId,
      permissions: [PERMISSIONS.TRANSFER_STOCK],
    });
    await prisma.userBranch.create({
      data: { userId: staff.id, branchId: destination.branchId, isOnDuty: true },
    });
    const stock = await seedStock(prisma, source.branchId, {
      quantity: 10,
      reservedQuantity: 8,
    });

    await createBranchProduct(prisma, destination.branchId, stock.productId, {
      sellingPrice: '20.00',
      isAvailable: true,
    });
    await prisma.inventory.create({
      data: {
        branchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 0,
        reservedQuantity: 0,
      },
    });

    const response = await http
      .post('/inventory/transfer')
      .set(bearer(staff.token))
      .send({
        sourceBranchId: source.branchId,
        destinationBranchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 5,
      });

    expect(response.status).toBe(400);

    const sourceInventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(sourceInventory.quantity).toBe(10);
    const destinationInventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: destination.branchId, batchId: stock.batchId },
      },
      select: { quantity: true },
    });
    expect(destinationInventory.quantity).toBe(0);
  });

  it('denies a transfer when the actor is not assigned to the destination branch', async () => {
    const source = await seedBranch(prisma);
    const destination = await seedBranch(prisma);
    const staff = await inventoryStaff(source.branchId);
    const stock = await seedStock(prisma, source.branchId, { quantity: 10 });

    await createBranchProduct(prisma, destination.branchId, stock.productId, {
      sellingPrice: '20.00',
      isAvailable: true,
    });
    await prisma.inventory.create({
      data: {
        branchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 0,
        reservedQuantity: 0,
      },
    });

    const response = await http
      .post('/inventory/transfer')
      .set(bearer(staff.token))
      .send({
        sourceBranchId: source.branchId,
        destinationBranchId: destination.branchId,
        batchId: stock.batchId,
        quantity: 1,
      });

    expect(response.status).toBe(403);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(10);
  });
});

describe('E2E inventory: movements ledger', () => {
  it('records a SALE movement when a delivery is confirmed', async () => {
    const setup = await seedDeliverySetup(prisma);
    const order = await placeOrder(ctx.app, setup, { quantity: 2 });

    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: setup.branchId,
      permissions: [
        PERMISSIONS.VIEW_ORDERS,
        PERMISSIONS.MANAGE_ORDERS,
        PERMISSIONS.MANAGE_DELIVERY,
        PERMISSIONS.VIEW_INVENTORY_MOVEMENTS,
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

    await http
      .patch(`/orders/${order.id}/prepare`)
      .set(bearer(staff.token))
      .expect(200);
    await http.patch(`/orders/${order.id}/ready`).set(bearer(staff.token)).expect(200);

    const trip = await http
      .post('/delivery/trips')
      .set(bearer(staff.token))
      .send({ branchId: setup.branchId, driverId: agent.id, orderIds: [order.id] })
      .expect(201);

    await http
      .patch(`/delivery/trips/${trip.body.id}/start`)
      .set(bearer(agent.token))
      .expect(200);

    const otp = ctx.email.latestDeliveryOtp(order.orderNumber);

    await http
      .patch(`/delivery/orders/${order.id}/confirm`)
      .set(bearer(agent.token))
      .send({ otp })
      .expect(200);

    const movements = await http
      .get(`/inventory/movements?branchId=${setup.branchId}`)
      .set(bearer(staff.token))
      .expect(200);

    const rows = movements.body.data ?? movements.body;

    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe('SALE');
    expect(rows[0].quantity).toBe(2);
  });

  it('returns an empty ledger for a fresh branch', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);

    const response = await http
      .get(`/inventory/movements?branchId=${branch.branchId}`)
      .set(bearer(staff.token))
      .expect(200);

    expect(response.body.data ?? response.body).toHaveLength(0);
  });

  it('rejects an invalid movement type filter', async () => {
    const branch = await seedBranch(prisma);
    const staff = await inventoryStaff(branch.branchId);

    const response = await http
      .get('/inventory/movements?type=NOPE')
      .set(bearer(staff.token));

    expect(response.status).toBe(400);
  });
});
