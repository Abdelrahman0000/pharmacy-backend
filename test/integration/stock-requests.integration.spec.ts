import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { StockRequestsService } from '../../src/inventory/stock-requests.service.js';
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
const client = prisma as unknown as PrismaService;
const inventoryService = new InventoryService(client);
const stockRequests = new StockRequestsService(
  client,
  inventoryService,
  new BatchesService(client),
);

type Fixture = {
  branchId: number;
  otherBranchId: number;
  productId: number;
  batchId: number;
  ownerId: number;
  multiManagerId: number;
  managerId: number;
  employeeId: number;
  customerId: number;
};

let fixture: Fixture;

beforeEach(async () => {
  await truncateAll(prisma);

  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const multiRole = await createRole(prisma, 'MULTI_BRANCH_MANAGER');
  const managerRole = await createRole(prisma, 'BRANCH_MANAGER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const otherBranch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '15.00' });
  await createBranchProduct(prisma, otherBranch.id, product.id, { sellingPrice: '15.00' });
  const batch = await createBatch(prisma, product.id, { expiryDate: daysFromNow(300) });
  await createInventory(prisma, branch.id, batch.id, 20);

  const owner = await createUser(prisma, ownerRole.id);
  const multiManager = await createUser(prisma, multiRole.id);
  const manager = await createUser(prisma, managerRole.id);
  const employee = await createUser(prisma, employeeRole.id);
  const customer = await createUser(prisma, customerRole.id);

  await assignBranch(prisma, multiManager.id, branch.id);
  await assignBranch(prisma, multiManager.id, otherBranch.id);
  await assignBranch(prisma, manager.id, branch.id);
  await assignBranch(prisma, employee.id, branch.id);

  fixture = {
    branchId: branch.id,
    otherBranchId: otherBranch.id,
    productId: product.id,
    batchId: batch.id,
    ownerId: owner.id,
    multiManagerId: multiManager.id,
    managerId: manager.id,
    employeeId: employee.id,
    customerId: customer.id,
  };
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function stockInRequest(overrides: Record<string, unknown> = {}) {
  return stockRequests.createStockInRequest(fixture.employeeId, {
    branchId: fixture.branchId,
    batchId: fixture.batchId,
    quantity: 10,
    ...overrides,
  });
}

describe('StockRequestsService.createStockInRequest', () => {
  it('creates a PENDING stock-in request for an existing batch', async () => {
    const request = await stockInRequest();

    expect(request.type).toBe('STOCK_IN');
    expect(request.status).toBe('PENDING');
    expect(request.quantity).toBe(10);
    expect(request.batchId).toBe(fixture.batchId);
    expect(request.requestedById).toBe(fixture.employeeId);
    expect(request.processedById).toBeNull();
  });

  it('creates a PENDING stock-in request for a brand new batch', async () => {
    const request = await stockRequests.createStockInRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      batchNumber: 'NEW-BATCH-1',
      expiryDate: dateOnly(240),
      quantity: 7,
    });

    expect(request.type).toBe('STOCK_IN');
    expect(request.batchId).toBeNull();
    expect(request.productId).toBe(fixture.productId);
    expect(request.batchNumber).toBe('NEW-BATCH-1');
    expect(request.expiryDate).not.toBeNull();
  });

  it('rejects a payload that supplies both batchId and new batch details', async () => {
    await expect(
      stockInRequest({
        productId: fixture.productId,
        batchNumber: 'BOTH',
        expiryDate: dateOnly(200),
      }),
    ).rejects.toThrow('Provide either batchId or productId, batchNumber and expiryDate');
  });

  it('rejects a payload that supplies neither batchId nor new batch details', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.branchId,
        quantity: 3,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects partial new batch details instead of creating a half-defined request', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.branchId,
        productId: fixture.productId,
        batchNumber: 'PARTIAL',
        quantity: 3,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await prisma.stockRequest.count()).toBe(0);
  });

  it('rejects a batchId combined with partial new batch details', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.branchId,
        batchId: fixture.batchId,
        productId: fixture.productId,
        quantity: 3,
      }),
    ).rejects.toThrow('New batch requires productId, batchNumber and expiryDate');
  });

  it('rejects an expiry date in the past', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.branchId,
        productId: fixture.productId,
        batchNumber: 'PAST',
        expiryDate: dateOnly(-5),
        quantity: 3,
      }),
    ).rejects.toThrow('Batch expiry date must be in the future');
  });

  it('rejects an inactive branch', async () => {
    const inactive = await createBranch(prisma, { isActive: false });

    await expect(
      stockRequests.createStockInRequest(fixture.ownerId, {
        branchId: inactive.id,
        batchId: fixture.batchId,
        quantity: 1,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a product that is not available in the branch', async () => {
    const otherProduct = await createProduct(prisma);

    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.branchId,
        productId: otherProduct.id,
        batchNumber: 'NOT-IN-BRANCH',
        expiryDate: dateOnly(200),
        quantity: 1,
      }),
    ).rejects.toThrow('Product is not available in this branch');
  });

  it('rejects a customer', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.customerId, {
        branchId: fixture.branchId,
        batchId: fixture.batchId,
        quantity: 1,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a branch outside the caller scope', async () => {
    await expect(
      stockRequests.createStockInRequest(fixture.employeeId, {
        branchId: fixture.otherBranchId,
        batchId: fixture.batchId,
        quantity: 1,
      }),
    ).rejects.toThrow('You are not allowed to access this branch');
  });
});

describe('StockRequestsService.createStockOutRequest', () => {
  it('creates a PENDING stock-out request', async () => {
    const request = await stockRequests.createStockOutRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 4,
    });

    expect(request.type).toBe('STOCK_OUT');
    expect(request.status).toBe('PENDING');
    expect(request.quantity).toBe(4);
  });

  it('accepts a batch that has no stock in the branch but can never be approved', async () => {
    const otherBatch = await createBatch(prisma, fixture.productId);
    await createInventory(prisma, fixture.otherBranchId, otherBatch.id, 5);

    const request = await stockRequests.createStockOutRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: otherBatch.id,
      quantity: 1,
    });

    expect(request.status).toBe('PENDING');

    await expect(
      stockRequests.approveRequest(fixture.managerId, request.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    const stored = await prisma.stockRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(stored.status).toBe('PENDING');

    const untouched = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.otherBranchId, batchId: otherBatch.id },
    });
    expect(untouched.quantity).toBe(5);
  });
});

describe('StockRequestsService.approveRequest', () => {
  it('stocks in an existing batch and marks the request approved', async () => {
    const request = await stockInRequest({ quantity: 6 });

    const result = await stockRequests.approveRequest(fixture.managerId, request.id);

    expect(result.request.status).toBe('APPROVED');
    expect(result.request.processedById).toBe(fixture.managerId);
    expect(result.request.processedAt).not.toBeNull();

    const stock = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId, batchId: fixture.batchId },
    });
    expect(stock.quantity).toBe(26);

    const movement = await prisma.stockMovement.findFirstOrThrow({
      where: { inventoryId: stock.id, type: 'STOCK_IN' },
    });
    expect(movement.quantity).toBe(6);
    expect(movement.quantityBefore).toBe(20);
    expect(movement.quantityAfter).toBe(26);
  });

  it('creates the batch for a new-batch request and backfills the batch id', async () => {
    const request = await stockRequests.createStockInRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      productId: fixture.productId,
      batchNumber: 'APPROVED-NEW',
      expiryDate: dateOnly(200),
      quantity: 9,
    });

    const result = await stockRequests.approveRequest(fixture.managerId, request.id);

    expect(result.request.batchId).not.toBeNull();
    const batch = await prisma.batch.findUniqueOrThrow({
      where: { id: result.request.batchId! },
    });
    expect(batch.batchNumber).toBe('APPROVED-NEW');

    const stock = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId, batchId: batch.id },
    });
    expect(stock.quantity).toBe(9);
  });

  it('stocks out for a stock-out request', async () => {
    const request = await stockRequests.createStockOutRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 5,
    });

    await stockRequests.approveRequest(fixture.managerId, request.id);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(15);
    const movement = await prisma.stockMovement.findFirstOrThrow({ where: { type: 'STOCK_OUT' } });
    expect(movement.quantityBefore).toBe(20);
    expect(movement.quantityAfter).toBe(15);
  });

  it('refuses to approve the same request twice without double stocking', async () => {
    const request = await stockInRequest({ quantity: 6 });
    await stockRequests.approveRequest(fixture.managerId, request.id);

    await expect(
      stockRequests.approveRequest(fixture.managerId, request.id),
    ).rejects.toThrow('Only pending requests can be approved');

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(26);
  });

  it('refuses to approve a rejected request', async () => {
    const request = await stockInRequest();
    await stockRequests.rejectRequest(fixture.managerId, request.id, 'Wrong quantity');

    await expect(
      stockRequests.approveRequest(fixture.managerId, request.id),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('denies an employee the right to approve', async () => {
    const request = await stockInRequest();

    await expect(
      stockRequests.approveRequest(fixture.employeeId, request.id),
    ).rejects.toThrow('You are not allowed to process stock requests');
  });

  it('denies a manager from another branch', async () => {
    const outsider = await createUser(
      prisma,
      (await prisma.role.findUniqueOrThrow({ where: { name: 'BRANCH_MANAGER' } })).id,
    );
    await assignBranch(prisma, outsider.id, fixture.otherBranchId);
    const request = await stockInRequest();

    await expect(
      stockRequests.approveRequest(outsider.id, request.id),
    ).rejects.toThrow('You are not allowed to access this branch');
  });

  it('keeps the request PENDING and the stock unchanged when the stock-out is impossible', async () => {
    const request = await stockRequests.createStockOutRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 21,
    });

    await expect(
      stockRequests.approveRequest(fixture.managerId, request.id),
    ).rejects.toBeInstanceOf(BadRequestException);

    const stored = await prisma.stockRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(stored.status).toBe('PENDING');
    expect(stored.processedById).toBeNull();

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
  });

  it('throws NotFound for an unknown request', async () => {
    await expect(
      stockRequests.approveRequest(fixture.managerId, 987654),
    ).rejects.toThrow('Stock request not found');
  });

  it('allows the company owner to approve any branch', async () => {
    const request = await stockRequests.createStockInRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 1,
    });

    const result = await stockRequests.approveRequest(fixture.ownerId, request.id);

    expect(result.request.status).toBe('APPROVED');
  });
});

describe('StockRequestsService.rejectRequest', () => {
  it('rejects a pending request and stores the reason', async () => {
    const request = await stockInRequest();

    const rejected = await stockRequests.rejectRequest(
      fixture.managerId,
      request.id,
      'Quantity exceeds shelf capacity',
    );

    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejectionReason).toBe('Quantity exceeds shelf capacity');
    expect(rejected.processedById).toBe(fixture.managerId);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(20);
  });

  it('refuses to reject twice', async () => {
    const request = await stockInRequest();
    await stockRequests.rejectRequest(fixture.managerId, request.id, 'First');

    await expect(
      stockRequests.rejectRequest(fixture.managerId, request.id, 'Second'),
    ).rejects.toThrow('Only pending requests can be rejected');
  });

  it('denies an employee the right to reject', async () => {
    const request = await stockInRequest();

    await expect(
      stockRequests.rejectRequest(fixture.employeeId, request.id, 'No'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('StockRequestsService.findAllRequests', () => {
  it('scopes the listing to the caller branches', async () => {
    const own = await stockInRequest();
    const foreign = await stockRequests.createStockInRequest(fixture.ownerId, {
      branchId: fixture.otherBranchId,
      batchId: fixture.batchId,
      quantity: 2,
    });

    const scoped = await stockRequests.findAllRequests(fixture.employeeId, { page: 1, limit: 10 });
    const global = await stockRequests.findAllRequests(fixture.ownerId, { page: 1, limit: 10 });

    expect(scoped.data.map((item) => item.id)).toEqual([own.id]);
    expect(global.data.map((item) => item.id).sort()).toEqual([own.id, foreign.id].sort());
  });

  it('filters by status and type and paginates', async () => {
    const first = await stockInRequest();
    await stockRequests.createStockOutRequest(fixture.employeeId, {
      branchId: fixture.branchId,
      batchId: fixture.batchId,
      quantity: 1,
    });
    await stockRequests.rejectRequest(fixture.managerId, first.id, 'Nope');

    const rejected = await stockRequests.findAllRequests(fixture.employeeId, {
      page: 1,
      limit: 10,
      status: 'REJECTED',
    });
    const stockOuts = await stockRequests.findAllRequests(fixture.employeeId, {
      page: 1,
      limit: 10,
      type: 'STOCK_OUT',
    });
    const paged = await stockRequests.findAllRequests(fixture.employeeId, { page: 2, limit: 1 });

    expect(rejected.data.map((item) => item.id)).toEqual([first.id]);
    expect(stockOuts.data).toHaveLength(1);
    expect(paged.pagination).toEqual({ total: 2, page: 2, limit: 1, totalPages: 2 });
  });

  it('rejects a customer', async () => {
    await expect(
      stockRequests.findAllRequests(fixture.customerId, { page: 1, limit: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects an explicit branch outside the caller scope', async () => {
    await expect(
      stockRequests.findAllRequests(fixture.employeeId, {
        page: 1,
        limit: 10,
        branchId: fixture.otherBranchId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('StockRequestsService.transferStock', () => {
  it('moves stock between two branches for a multi-branch manager', async () => {
    await prisma.inventory.create({
      data: { branchId: fixture.otherBranchId, batchId: fixture.batchId, quantity: 0 },
    });

    await stockRequests.transferStock(
      fixture.multiManagerId,
      fixture.branchId,
      fixture.otherBranchId,
      fixture.batchId,
      8,
    );

    const source = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    const destination = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.otherBranchId },
    });
    expect(source.quantity).toBe(12);
    expect(destination.quantity).toBe(8);
    expect(await prisma.stockMovement.count({ where: { type: 'TRANSFER_OUT' } })).toBe(1);
    expect(await prisma.stockMovement.count({ where: { type: 'TRANSFER_IN' } })).toBe(1);
  });

  it('denies a single-branch manager', async () => {
    await expect(
      stockRequests.transferStock(
        fixture.managerId,
        fixture.branchId,
        fixture.otherBranchId,
        fixture.batchId,
        1,
      ),
    ).rejects.toThrow('Only multi-branch managers and company owners can transfer stock');
  });

  it('denies a destination outside the caller scope', async () => {
    const thirdBranch = await createBranch(prisma);
    await createBranchProduct(prisma, thirdBranch.id, fixture.productId);

    await expect(
      stockRequests.transferStock(
        fixture.multiManagerId,
        fixture.branchId,
        thirdBranch.id,
        fixture.batchId,
        1,
      ),
    ).rejects.toThrow('You are not allowed to access this branch');
  });
});

describe('StockRequestsService.findMovements', () => {
  it('limits an employee to movements of their own branches', async () => {
    await stockRequests.approveRequest(
      fixture.managerId,
      (await stockInRequest({ quantity: 3 })).id,
    );

    const own = await stockRequests.findMovements(fixture.employeeId, { page: 1, limit: 10 });

    expect(own.data).toHaveLength(1);

    await expect(
      stockRequests.findMovements(fixture.employeeId, {
        page: 1,
        limit: 10,
        branchId: fixture.otherBranchId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
