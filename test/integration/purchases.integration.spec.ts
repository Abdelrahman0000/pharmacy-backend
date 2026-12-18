import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { PurchasesService } from '../../src/purchases/purchases.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { BatchesService } from '../../src/batches/batches.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  assignBranch,
  createBranch,
  createBranchProduct,
  createProduct,
  createRole,
  createSupplier,
  createUser,
  dateOnly,
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const inventoryService = new InventoryService(client);
const batchesService = new BatchesService(client);
const purchases = new PurchasesService(client, inventoryService, batchesService);

type Fixture = { branchId: number; otherBranchId: number; productId: number; employeeId: number; ownerId: number; customerId: number; supplierId: number };

let fixture: Fixture;

function payload(overrides: Partial<{ invoiceNumber: string; quantity: number; expiryDate: string; supplierId: number; branchId: number; productId: number }> = {}) {
  return {
    supplierId: overrides.supplierId ?? fixture.supplierId,
    branchId: overrides.branchId ?? fixture.branchId,
    invoiceNumber: overrides.invoiceNumber ?? `INV-${uniqueSuffix()}`,
    items: [
      {
        productId: overrides.productId ?? fixture.productId,
        quantity: overrides.quantity ?? 10,
        unitCost: 5.5,
        batchNumber: `PB-${uniqueSuffix()}`,
        expiryDate: overrides.expiryDate ?? dateOnly(180),
      },
    ],
  };
}

beforeEach(async () => {
  await truncateAll(prisma);

  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const otherBranch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id);
  const supplier = await createSupplier(prisma);

  const owner = await createUser(prisma, ownerRole.id);
  const employee = await createUser(prisma, employeeRole.id);
  const customer = await createUser(prisma, customerRole.id);
  await assignBranch(prisma, employee.id, branch.id);

  fixture = {
    branchId: branch.id,
    otherBranchId: otherBranch.id,
    productId: product.id,
    employeeId: employee.id,
    ownerId: owner.id,
    customerId: customer.id,
    supplierId: supplier.id,
  };
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('PurchasesService.createPurchase', () => {
  it('creates a DRAFT purchase with the computed total', async () => {
    const purchase = await purchases.createPurchase(fixture.employeeId, payload({ quantity: 4 }));

    expect(purchase.status).toBe('DRAFT');
    expect(Number(purchase.totalAmount)).toBe(22);
    const items = await prisma.purchaseItem.findMany({ where: { purchaseId: purchase.id } });
    expect(items).toHaveLength(1);
    expect(items[0].batchId).toBeNull();
  });

  it('rejects a duplicate invoice number for the same supplier', async () => {
    const invoiceNumber = `INV-DUPE-${uniqueSuffix()}`;
    await purchases.createPurchase(fixture.employeeId, payload({ invoiceNumber }));

    await expect(
      purchases.createPurchase(fixture.employeeId, payload({ invoiceNumber })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects items expiring within ten days', async () => {
    await expect(
      purchases.createPurchase(fixture.employeeId, payload({ expiryDate: dateOnly(5) })),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await prisma.purchase.count()).toBe(0);
  });

  it('rejects an inactive supplier', async () => {
    const inactive = await createSupplier(prisma, false);

    await expect(
      purchases.createPurchase(fixture.employeeId, payload({ supplierId: inactive.id })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown supplier', async () => {
    await expect(
      purchases.createPurchase(fixture.employeeId, payload({ supplierId: 999999 })),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a branch outside the employee scope', async () => {
    await expect(
      purchases.createPurchase(fixture.employeeId, payload({ branchId: fixture.otherBranchId })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a customer', async () => {
    await expect(
      purchases.createPurchase(fixture.customerId, payload()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('PurchasesService.approvePurchase', () => {
  it('creates the batch, stocks the inventory and flips the status', async () => {
    const purchase = await purchases.createPurchase(fixture.employeeId, payload({ quantity: 12 }));

    const result = await purchases.approvePurchase(fixture.employeeId, purchase.id);

    expect(result.purchase.status).toBe('APPROVED');

    const items = await prisma.purchaseItem.findMany({ where: { purchaseId: purchase.id } });
    expect(items[0].batchId).not.toBeNull();

    const inventory = await prisma.inventory.findFirstOrThrow({
      where: { branchId: fixture.branchId, batchId: items[0].batchId! },
    });
    expect(inventory.quantity).toBe(12);

    const movements = await prisma.stockMovement.findMany({ where: { inventoryId: inventory.id } });
    expect(movements).toHaveLength(1);
    expect(movements[0].type).toBe('STOCK_IN');
    expect(movements[0].quantityAfter).toBe(12);
  });

  it('reuses an existing batch with the same number and expiry', async () => {
    const expiryDate = dateOnly(240);
    const first = await purchases.createPurchase(
      fixture.employeeId,
      { ...payload({ quantity: 3 }), items: [{ productId: fixture.productId, quantity: 3, unitCost: 2, batchNumber: 'SHARED-BATCH', expiryDate }] },
    );
    await purchases.approvePurchase(fixture.employeeId, first.id);

    const second = await purchases.createPurchase(
      fixture.employeeId,
      { ...payload({ quantity: 4 }), items: [{ productId: fixture.productId, quantity: 4, unitCost: 2, batchNumber: 'SHARED-BATCH', expiryDate }] },
    );
    await purchases.approvePurchase(fixture.employeeId, second.id);

    expect(await prisma.batch.count({ where: { productId: fixture.productId } })).toBe(1);
    const inventory = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(inventory.quantity).toBe(7);
  });

  it('refuses to approve the same purchase twice', async () => {
    const purchase = await purchases.createPurchase(fixture.employeeId, payload());
    await purchases.approvePurchase(fixture.employeeId, purchase.id);

    await expect(
      purchases.approvePurchase(fixture.employeeId, purchase.id),
    ).rejects.toBeInstanceOf(ConflictException);

    const inventory = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(inventory.quantity).toBe(10);
  });

  it('rolls back the whole approval when one item fails', async () => {
    const inactiveProduct = await createProduct(prisma, { isActive: false });
    const purchase = await purchases.createPurchase(fixture.employeeId, payload());
    await prisma.purchaseItem.create({
      data: {
        purchaseId: purchase.id,
        productId: inactiveProduct.id,
        quantity: 5,
        unitCost: 1,
        batchNumber: 'INACTIVE-ITEM',
        expiryDate: new Date(dateOnly(200)),
      },
    });

    await expect(
      purchases.approvePurchase(fixture.employeeId, purchase.id),
    ).rejects.toBeInstanceOf(NotFoundException);

    const stored = await prisma.purchase.findUniqueOrThrow({ where: { id: purchase.id } });
    expect(stored.status).toBe('DRAFT');
    expect(await prisma.inventory.count({ where: { branchId: fixture.branchId } })).toBe(0);
  });

  it('throws NotFound for an unknown purchase', async () => {
    await expect(
      purchases.approvePurchase(fixture.ownerId, 424242),
    ).rejects.toThrow('Purchase with ID 424242 not found');
  });
});

describe('PurchasesService.cancelPurchase', () => {
  it('deletes a draft purchase and its items', async () => {
    const purchase = await purchases.createPurchase(fixture.employeeId, payload());

    const result = await purchases.cancelPurchase(fixture.employeeId, purchase.id);

    expect(result).toEqual({
      message: 'Purchase cancelled and deleted successfully',
      purchaseId: purchase.id,
    });
    expect(await prisma.purchase.count({ where: { id: purchase.id } })).toBe(0);
    expect(await prisma.purchaseItem.count({ where: { purchaseId: purchase.id } })).toBe(0);
  });

  it('refuses to cancel an approved purchase', async () => {
    const purchase = await purchases.createPurchase(fixture.employeeId, payload());
    await purchases.approvePurchase(fixture.employeeId, purchase.id);

    await expect(
      purchases.cancelPurchase(fixture.employeeId, purchase.id),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
