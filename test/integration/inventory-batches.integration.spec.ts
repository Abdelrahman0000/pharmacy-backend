import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { formatInTimeZone } from 'date-fns-tz';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { InventoryService } from '../../src/inventory/inventory.service.js';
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
  dateOnly,
  daysFromNow,
} from './support/factories.js';

const prisma = createClient();
const inventory = new InventoryService(prisma as unknown as PrismaService);
const batches = new BatchesService(prisma as unknown as PrismaService);

type Fixture = {
  branchId: number;
  productId: number;
  batchId: number;
  ownerId: number;
  employeeId: number;
  managerId: number;
};

let fixture: Fixture;

beforeEach(async () => {
  await truncateAll(prisma);

  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const managerRole = await createRole(prisma, 'BRANCH_MANAGER');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '20.00' });
  const batch = await createBatch(prisma, product.id);

  const owner = await createUser(prisma, ownerRole.id);
  const employee = await createUser(prisma, employeeRole.id);
  const manager = await createUser(prisma, managerRole.id);
  const customer = await createUser(prisma, customerRole.id);
  await assignBranch(prisma, employee.id, branch.id);
  await assignBranch(prisma, manager.id, branch.id);
  await assignBranch(prisma, customer.id, branch.id);

  fixture = {
    branchId: branch.id,
    productId: product.id,
    batchId: batch.id,
    ownerId: owner.id,
    employeeId: employee.id,
    managerId: manager.id,
  };

  (fixture as Fixture & { customerId: number }).customerId = customer.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('InventoryService.stockIn', () => {
  it('creates the inventory row and a movement with before and after quantities', async () => {
    const result = await inventory.stockIn({
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 40,
    });

    expect(result.inventory.quantity).toBe(40);
    expect(result.movement.type).toBe('STOCK_IN');
    expect(result.movement.quantityBefore).toBe(0);
    expect(result.movement.quantityAfter).toBe(40);
    expect(result.movement.quantity).toBe(40);
  });

  it('increments an existing inventory row and records the delta', async () => {
    await inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 10 });
    const second = await inventory.stockIn({
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 5,
    });

    expect(second.inventory.quantity).toBe(15);
    expect(second.movement.quantityBefore).toBe(10);
    expect(second.movement.quantityAfter).toBe(15);
  });

  it('rejects zero, negative and fractional quantities', async () => {
    for (const quantity of [0, -1, 1.5]) {
      await expect(
        inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    expect(await prisma.inventory.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it('rejects an inactive branch', async () => {
    const inactiveBranch = await createBranch(prisma, { isActive: false });

    await expect(
      inventory.stockIn({ branchId: inactiveBranch.id, batchId: fixture.batchId, quantity: 1 }),
    ).rejects.toThrow('Branch not found or inactive');
  });

  it('rejects an inactive product', async () => {
    const inactiveProduct = await createProduct(prisma, { isActive: false });
    const batch = await createBatch(prisma, inactiveProduct.id);

    await expect(
      inventory.stockIn({ branchId: fixture.branchId, batchId: batch.id, quantity: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a product that is not available in the branch', async () => {
    const otherProduct = await createProduct(prisma);
    const batch = await createBatch(prisma, otherProduct.id);

    await expect(
      inventory.stockIn({ branchId: fixture.branchId, batchId: batch.id, quantity: 1 }),
    ).rejects.toThrow('Product is not available in this branch');
  });
});

describe('InventoryService.stockOut', () => {
  beforeEach(async () => {
    await inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 30 });
  });

  it('decrements inventory and records the movement', async () => {
    const result = await inventory.stockOut({
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 12,
    });

    expect(result.updatedInventory.quantity).toBe(18);
    expect(result.movement.type).toBe('STOCK_OUT');
    expect(result.movement.quantityBefore).toBe(30);
    expect(result.movement.quantityAfter).toBe(18);
  });

  it('rejects a withdrawal larger than the available quantity and keeps stock intact', async () => {
    await expect(
      inventory.stockOut({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 31 }),
    ).rejects.toThrow('Insufficient available stock');

    const row = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(row.quantity).toBe(30);
  });

  it('subtracts reserved stock from what can be withdrawn', async () => {
    await prisma.inventory.updateMany({
      where: { branchId: fixture.branchId },
      data: { reservedQuantity: 25 },
    });

    await expect(
      inventory.stockOut({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 6 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const allowed = await inventory.stockOut({
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 5,
    });
    expect(allowed.updatedInventory.quantity).toBe(25);
    expect(allowed.updatedInventory.reservedQuantity).toBe(25);
  });

  it('throws NotFound when no inventory row exists for the batch', async () => {
    const freshBatch = await createBatch(prisma, fixture.productId);

    await expect(
      inventory.stockOut({ branchId: fixture.branchId, batchId: freshBatch.id, quantity: 1 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('never oversells under concurrent withdrawals', async () => {
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        inventory.stockOut({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 8 }),
      ),
    );

    const fulfilled = attempts.filter((item) => item.status === 'fulfilled');
    const rejected = attempts.filter((item) => item.status === 'rejected');

    const row = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });

    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(row.quantity).toBe(30 - fulfilled.length * 8);
    expect(row.quantity).toBeGreaterThanOrEqual(0);
    expect(rejected.length).toBe(5 - fulfilled.length);
  });
});

describe('InventoryService.stockTransfer', () => {
  let destinationId: number;

  beforeEach(async () => {
    const destination = await createBranch(prisma);
    await createBranchProduct(prisma, destination.id, fixture.productId);
    destinationId = destination.id;
    await inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 20 });
  });

  it('moves stock between branches and writes both movements', async () => {
    const result = await inventory.stockTransfer(
      fixture.branchId,
      destinationId,
      fixture.batchId,
      7,
    );

    expect(result.deductFromInventory.inventory.quantity).toBe(13);
    expect(result.addToInventory.quantity).toBe(7);
    expect(result.movementDeductTransaction.type).toBe('TRANSFER_OUT');
    expect(result.movementAddTransaction.type).toBe('TRANSFER_IN');
    expect(result.movementAddTransaction.quantityBefore).toBe(0);
    expect(result.movementAddTransaction.quantityAfter).toBe(7);
  });

  it('rejects a transfer to the same branch', async () => {
    await expect(
      inventory.stockTransfer(fixture.branchId, fixture.branchId, fixture.batchId, 1),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rolls back completely when the source has insufficient stock', async () => {
    await expect(
      inventory.stockTransfer(fixture.branchId, destinationId, fixture.batchId, 21),
    ).rejects.toBeInstanceOf(BadRequestException);

    const source = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    const destination = await prisma.inventory.findFirst({ where: { branchId: destinationId } });

    expect(source.quantity).toBe(20);
    expect(destination).toBeNull();
    expect(
      await prisma.stockMovement.count({ where: { type: { in: ['TRANSFER_IN', 'TRANSFER_OUT'] } } }),
    ).toBe(0);
  });
});

describe('InventoryService.findMovements', () => {
  beforeEach(async () => {
    await inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 10 });
    await inventory.stockOut({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 4 });
  });

  it('returns paginated movements filtered by type', async () => {
    const result = await inventory.findMovements({ page: 1, limit: 10, type: 'STOCK_OUT' });

    expect(result.data).toHaveLength(1);
    expect(result.data[0].type).toBe('STOCK_OUT');
    expect(result.pagination).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1 });
  });

  it('refuses a branch outside the caller scope', async () => {
    const otherBranch = await createBranch(prisma);

    await expect(
      inventory.findMovements(
        { page: 1, limit: 10, branchId: otherBranch.id },
        [fixture.branchId],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('restricts results to the allowed branches when no branch filter is given', async () => {
    const result = await inventory.findMovements({ page: 1, limit: 10 }, [999]);

    expect(result.data).toHaveLength(0);
    expect(result.pagination.total).toBe(0);
  });

  it('rejects an inverted date range', async () => {
    await expect(
      inventory.findMovements({ page: 1, limit: 10, startDate: '2026-05-10', endDate: '2026-05-01' }),
    ).rejects.toThrow('Start date cannot be after end date');
  });
});

describe('BatchesService', () => {
  it('creates a batch and stores the Cairo midnight as UTC', async () => {
    const product = await createProduct(prisma);
    const expiry = dateOnly(200);

    const batch = await prisma.$transaction((tx) =>
      batches.createTransactionBatch(tx, {
        productId: product.id,
        batchNumber: 'BATCH-NEW-1',
        expiryDate: expiry,
      }),
    );

    expect(batch.batchNumber).toBe('BATCH-NEW-1');
    expect(formatInTimeZone(batch.expiryDate, 'Africa/Cairo', 'yyyy-MM-dd')).toBe(expiry);
  });

  it('returns the existing batch when the number and expiry match', async () => {
    const product = await createProduct(prisma);
    const expiry = dateOnly(300);
    const existing = await prisma.$transaction((tx) =>
      batches.createTransactionBatch(tx, {
        productId: product.id,
        batchNumber: 'BATCH-SAME',
        expiryDate: expiry,
      }),
    );

    const batch = await prisma.$transaction((tx) =>
      batches.createTransactionBatch(tx, {
        productId: product.id,
        batchNumber: 'BATCH-SAME',
        expiryDate: expiry,
      }),
    );

    expect(batch.id).toBe(existing.id);
    expect(await prisma.batch.count({ where: { productId: product.id } })).toBe(1);
  });

  it('rejects the same batch number with a different expiry date', async () => {
    const product = await createProduct(prisma);
    await createBatch(prisma, product.id, {
      batchNumber: 'BATCH-CLASH',
      expiryDate: daysFromNow(100),
    });

    await expect(
      prisma.$transaction((tx) =>
        batches.createTransactionBatch(tx, {
          productId: product.id,
          batchNumber: 'BATCH-CLASH',
          expiryDate: dateOnly(400),
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an inactive product', async () => {
    const product = await createProduct(prisma, { isActive: false });

    await expect(
      prisma.$transaction((tx) =>
        batches.createTransactionBatch(tx, {
          productId: product.id,
          batchNumber: 'BATCH-INACTIVE',
          expiryDate: dateOnly(200),
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('denies a customer from listing batches', async () => {
    const customerId = (fixture as Fixture & { customerId: number }).customerId;

    await expect(batches.findAll(customerId)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies an inactive user from listing batches', async () => {
    const employeeRole = await prisma.role.findUniqueOrThrow({ where: { name: 'EMPLOYEE' } });
    const inactive = await createUser(prisma, employeeRole.id, { isActive: false });

    await expect(batches.findAll(inactive.id)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('scopes an employee to batches stocked in their branches', async () => {
    const visible = await createBatch(prisma, fixture.productId);
    await createInventory(prisma, fixture.branchId, visible.id, 5);
    const hiddenBranch = await createBranch(prisma);
    const hidden = await createBatch(prisma, fixture.productId);
    await createInventory(prisma, hiddenBranch.id, hidden.id, 5);

    const result = await batches.findAll(fixture.employeeId);

    expect(result.map((item) => item.id)).toContain(visible.id);
    expect(result.map((item) => item.id)).not.toContain(hidden.id);
  });

  it('shows every batch to the company owner', async () => {
    const hiddenBranch = await createBranch(prisma);
    const hidden = await createBatch(prisma, fixture.productId);
    await createInventory(prisma, hiddenBranch.id, hidden.id, 5);

    const result = await batches.findAll(fixture.ownerId);

    expect(result.map((item) => item.id)).toContain(hidden.id);
  });

  it('throws NotFound when the batch is outside the caller scope', async () => {
    const hiddenBranch = await createBranch(prisma);
    const hidden = await createBatch(prisma, fixture.productId);
    await createInventory(prisma, hiddenBranch.id, hidden.id, 5);

    await expect(batches.findOne(hidden.id, fixture.employeeId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('denies batch updates to an employee and to a branch manager', async () => {
    await expect(
      batches.update(fixture.batchId, { batchNumber: 'X' }, fixture.employeeId),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      batches.update(fixture.batchId, { batchNumber: 'X' }, fixture.managerId),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects an empty update payload', async () => {
    await expect(batches.update(fixture.batchId, {}, fixture.ownerId)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects an update once the batch has stock movement history', async () => {
    await inventory.stockIn({ branchId: fixture.branchId, batchId: fixture.batchId, quantity: 3 });

    await expect(
      batches.update(fixture.batchId, { batchNumber: 'RENAMED' }, fixture.ownerId),
    ).rejects.toBeInstanceOf(ConflictException);

    const stored = await prisma.batch.findUniqueOrThrow({ where: { id: fixture.batchId } });
    expect(stored.batchNumber).not.toBe('RENAMED');
  });

  it('updates a batch that has no history', async () => {
    const updated = await batches.update(
      fixture.batchId,
      { batchNumber: 'RENAMED-OK', expiryDate: dateOnly(500) },
      fixture.ownerId,
    );

    expect(updated.batchNumber).toBe('RENAMED-OK');
    expect(formatInTimeZone(updated.expiryDate, 'Africa/Cairo', 'yyyy-MM-dd')).toBe(dateOnly(500));
  });
});
