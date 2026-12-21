import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { InventoryService } from '../../src/inventory/inventory.service.js';
import { StockRequestsService } from '../../src/inventory/stock-requests.service.js';
import { BatchesService } from '../../src/batches/batches.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  assignBranch,
  createBatch,
  createBranch,
  createBranchProduct,
  createInventory,
  createProduct,
  createRole,
  createUser,
  daysFromNow,
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const inventoryService = new InventoryService(client);
const stockRequests = new StockRequestsService(
  client,
  inventoryService,
  new BatchesService(client),
);

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await truncateAll(prisma);
});

type Fixture = {
  branchId: number;
  productId: number;
  employeeId: number;
  ownerId: number;
};

async function buildFixture(): Promise<Fixture> {
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '20.00' });
  const employee = await createUser(prisma, employeeRole.id);
  await assignBranch(prisma, employee.id, branch.id);
  const owner = await createUser(prisma, ownerRole.id);

  return {
    branchId: branch.id,
    productId: product.id,
    employeeId: employee.id,
    ownerId: owner.id,
  };
}

describe('inventory concurrency', () => {
  it('applies every concurrent first stock-in of the same batch exactly once', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(400),
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        inventoryService.stockIn({
          branchId: fixture.branchId,
          batchId: batch.id,
          quantity: 2,
        }),
      ),
    );

    expect(results).toHaveLength(5);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: fixture.branchId, batchId: batch.id },
      },
    });

    expect(inventory.quantity).toBe(10);
    expect(inventory.reservedQuantity).toBe(0);

    const movements = await prisma.stockMovement.findMany({
      where: { inventoryId: inventory.id },
      orderBy: { id: 'asc' },
    });

    expect(movements).toHaveLength(5);
    expect(movements.map((movement) => movement.quantity)).toEqual([2, 2, 2, 2, 2]);
    expect(movements[0].quantityBefore).toBe(0);
    expect(movements[4].quantityAfter).toBe(10);
    expect(movements.map((movement) => movement.quantityBefore)).toEqual([0, 2, 4, 6, 8]);
  });

  it('applies every concurrent transfer into a branch that has no inventory row yet', async () => {
    const fixture = await buildFixture();
    const destination = await createBranch(prisma);
    await createBranchProduct(prisma, destination.id, fixture.productId, {
      sellingPrice: '20.00',
    });
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(400),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 20);

    await Promise.all(
      Array.from({ length: 4 }, () =>
        inventoryService.stockTransfer(
          fixture.branchId,
          destination.id,
          batch.id,
          3,
        ),
      ),
    );

    const source = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: fixture.branchId, batchId: batch.id },
      },
    });
    const target = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: destination.id, batchId: batch.id },
      },
    });

    expect(source.quantity).toBe(8);
    expect(target.quantity).toBe(12);

    const movements = await prisma.stockMovement.findMany({
      where: {
        inventoryId: target.id,
        type: 'TRANSFER_IN',
      },
      orderBy: { id: 'asc' },
    });

    expect(movements).toHaveLength(4);
    expect(movements.map((movement) => movement.quantityBefore)).toEqual([0, 3, 6, 9]);
    expect(movements[3].quantityAfter).toBe(12);
  });

  it('never lets concurrent withdrawals and reservations push stock below zero', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(400),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 5, 2);

    const withdrawals = Array.from({ length: 4 }, () =>
      inventoryService
        .stockOut({ branchId: fixture.branchId, batchId: batch.id, quantity: 2 })
        .then(
          () => 'ok',
          () => 'rejected',
        ),
    );

    const outcomes = await Promise.all(withdrawals);

    expect(outcomes.filter((outcome) => outcome === 'ok')).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: fixture.branchId, batchId: batch.id },
      },
    });

    expect(inventory.quantity).toBe(3);
    expect(inventory.reservedQuantity).toBe(2);
    expect(inventory.quantity - inventory.reservedQuantity).toBe(1);
  });

  it('applies a stock request approval exactly once when two approvals race', async () => {
    const fixture = await buildFixture();
    const batch = await createBatch(prisma, fixture.productId, {
      expiryDate: daysFromNow(400),
    });
    await createInventory(prisma, fixture.branchId, batch.id, 10);

    const request = await stockRequests.createStockInRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: batch.id,
      quantity: 7,
    });

    const results = await Promise.allSettled([
      stockRequests.approveRequest(fixture.ownerId, request.id),
      stockRequests.approveRequest(fixture.ownerId, request.id),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: {
        branchId_batchId: { branchId: fixture.branchId, batchId: batch.id },
      },
    });

    expect(inventory.quantity).toBe(17);

    const movements = await prisma.stockMovement.count({
      where: { inventoryId: inventory.id, type: 'STOCK_IN' },
    });

    expect(movements).toBe(1);
  });
});
