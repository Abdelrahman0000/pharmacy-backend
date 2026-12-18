import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';

import { SalesService } from '../../src/sales/sales.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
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
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();
const client = prisma as unknown as PrismaService;
const sales = new SalesService(client, new InventoryService(client));

type Fixture = {
  branchId: number;
  otherBranchId: number;
  productId: number;
  employeeId: number;
  ownerId: number;
  customerId: number;
};

let fixture: Fixture;

async function stockedBatch(daysToExpiry: number, quantity: number, reserved = 0) {
  const batch = await createBatch(prisma, fixture.productId, { expiryDate: daysFromNow(daysToExpiry) });
  await createInventory(prisma, fixture.branchId, batch.id, quantity, reserved);
  return batch;
}

beforeEach(async () => {
  await truncateAll(prisma);

  const ownerRole = await createRole(prisma, 'COMPANY_OWNER');
  const employeeRole = await createRole(prisma, 'EMPLOYEE');
  const customerRole = await createRole(prisma, 'CUSTOMER');

  const branch = await createBranch(prisma);
  const otherBranch = await createBranch(prisma);
  const product = await createProduct(prisma);
  await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '12.50' });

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
  };
});

afterAll(async () => {
  await prisma.$disconnect();
});

function salePayload(quantity: number, overrides: Record<string, unknown> = {}) {
  return {
    branchId: fixture.branchId,
    invoiceNumber: `SALE-${uniqueSuffix()}`,
    items: [{ productId: fixture.productId, quantity }],
    ...overrides,
  };
}

describe('SalesService.createSales', () => {
  it('consumes the earliest expiring batch first (FEFO)', async () => {
    const late = await stockedBatch(300, 10);
    const early = await stockedBatch(30, 10);

    const sale = await sales.createSales(fixture.employeeId, salePayload(4));

    const items = await prisma.salesItem.findMany({ where: { salesId: sale.id } });
    expect(items).toHaveLength(1);
    expect(items[0].batchId).toBe(early.id);
    expect(items[0].batchId).not.toBe(late.id);
    expect(Number(items[0].unitPrice)).toBe(12.5);
    expect(Number(sale.totalAmount)).toBe(50);

    const earlyStock = await prisma.inventory.findFirstOrThrow({ where: { batchId: early.id } });
    const lateStock = await prisma.inventory.findFirstOrThrow({ where: { batchId: late.id } });
    expect(earlyStock.quantity).toBe(6);
    expect(lateStock.quantity).toBe(10);
  });

  it('splits one line across batches when the first batch is too small', async () => {
    const early = await stockedBatch(20, 3);
    const later = await stockedBatch(200, 10);

    const sale = await sales.createSales(fixture.employeeId, salePayload(5));

    const items = await prisma.salesItem.findMany({
      where: { salesId: sale.id },
      orderBy: { quantity: 'desc' },
    });
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.batchId === early.id)?.quantity).toBe(3);
    expect(items.find((item) => item.batchId === later.id)?.quantity).toBe(2);
  });

  it('never allocates expired batches', async () => {
    const expired = await createBatch(prisma, fixture.productId, { expiryDate: daysFromNow(-5) });
    await createInventory(prisma, fixture.branchId, expired.id, 10);
    await stockedBatch(100, 2);

    await expect(
      sales.createSales(fixture.employeeId, salePayload(5)),
    ).rejects.toThrow('Insufficient stock');

    const expiredStock = await prisma.inventory.findFirstOrThrow({ where: { batchId: expired.id } });
    expect(expiredStock.quantity).toBe(10);
  });

  it('rejects a sale larger than the available stock without side effects', async () => {
    await stockedBatch(100, 3);

    await expect(
      sales.createSales(fixture.employeeId, salePayload(4)),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await prisma.sales.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
    const stock = await prisma.inventory.findFirstOrThrow({ where: { branchId: fixture.branchId } });
    expect(stock.quantity).toBe(3);
  });

  it('rejects duplicate products in the same sale', async () => {
    await stockedBatch(100, 10);

    await expect(
      sales.createSales(fixture.employeeId, {
        branchId: fixture.branchId,
        invoiceNumber: `SALE-${uniqueSuffix()}`,
        items: [
          { productId: fixture.productId, quantity: 1 },
          { productId: fixture.productId, quantity: 2 },
        ],
      }),
    ).rejects.toThrow('Duplicate products are not allowed in the same sale');
  });

  it('rejects a product that is not available in the branch', async () => {
    const unavailable = await createProduct(prisma);
    await createBranchProduct(prisma, fixture.branchId, unavailable.id, { isAvailable: false });

    await expect(
      sales.createSales(fixture.employeeId, {
        branchId: fixture.branchId,
        invoiceNumber: `SALE-${uniqueSuffix()}`,
        items: [{ productId: unavailable.id, quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a duplicate invoice number', async () => {
    await stockedBatch(100, 10);
    const invoiceNumber = `SALE-DUPE-${uniqueSuffix()}`;
    await sales.createSales(fixture.employeeId, salePayload(1, { invoiceNumber }));

    await expect(
      sales.createSales(fixture.employeeId, salePayload(1, { invoiceNumber })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a customer and a branch outside the employee scope', async () => {
    await stockedBatch(100, 10);

    await expect(
      sales.createSales(fixture.customerId, salePayload(1)),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      sales.createSales(fixture.employeeId, salePayload(1, { branchId: fixture.otherBranchId })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('skips a fully reserved batch and uses the next batch that has free stock', async () => {
    const reserved = await stockedBatch(10, 10, 10);
    const free = await stockedBatch(200, 10);

    const sale = await sales.createSales(fixture.employeeId, salePayload(5));

    const items = await prisma.salesItem.findMany({ where: { salesId: sale.id } });
    expect(items[0].batchId).toBe(free.id);
    expect(items.some((item) => item.batchId === reserved.id)).toBe(false);

    const reservedStock = await prisma.inventory.findFirstOrThrow({ where: { batchId: reserved.id } });
    expect(reservedStock.quantity).toBe(10);
    expect(reservedStock.reservedQuantity).toBe(10);
  });
});

describe('SalesService.createSalesReturn', () => {
  async function completedSale(quantity = 6) {
    await stockedBatch(120, 20);
    const sale = await sales.createSales(fixture.employeeId, salePayload(quantity));
    const item = await prisma.salesItem.findFirstOrThrow({ where: { salesId: sale.id } });
    return { sale, item };
  }

  it('restocks the sold batch and records a STOCK_RETURN movement', async () => {
    const { sale, item } = await completedSale(6);

    const result = await sales.createSalesReturn(fixture.employeeId, {
      salesId: sale.id,
      returnNumber: `RET-${uniqueSuffix()}`,
      items: [{ salesItemId: item.id, quantity: 2 }],
    });

    expect(Number(result.totalAmount)).toBe(25);
    const stock = await prisma.inventory.findFirstOrThrow({ where: { batchId: item.batchId } });
    expect(stock.quantity).toBe(16);

    const movement = await prisma.stockMovement.findFirstOrThrow({ where: { type: 'STOCK_RETURN' } });
    expect(movement.quantity).toBe(2);
    expect(movement.quantityBefore).toBe(14);
    expect(movement.quantityAfter).toBe(16);
  });

  it('rejects returning more than the remaining sold quantity', async () => {
    const { sale, item } = await completedSale(6);
    const returnNumber = `RET-${uniqueSuffix()}`;
    await sales.createSalesReturn(fixture.employeeId, {
      salesId: sale.id,
      returnNumber,
      items: [{ salesItemId: item.id, quantity: 4 }],
    });

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber: `RET-${uniqueSuffix()}`,
        items: [{ salesItemId: item.id, quantity: 3 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const stock = await prisma.inventory.findFirstOrThrow({ where: { batchId: item.batchId } });
    expect(stock.quantity).toBe(18);
  });

  it('rejects duplicate sales items in one return', async () => {
    const { sale, item } = await completedSale(6);

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber: `RET-${uniqueSuffix()}`,
        items: [
          { salesItemId: item.id, quantity: 1 },
          { salesItemId: item.id, quantity: 1 },
        ],
      }),
    ).rejects.toThrow('Duplicate sales items are not allowed');
  });

  it('rejects an empty return', async () => {
    const { sale } = await completedSale();

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber: `RET-${uniqueSuffix()}`,
        items: [],
      }),
    ).rejects.toThrow('Sales return must contain at least one item');
  });

  it('rejects a duplicate return number', async () => {
    const { sale, item } = await completedSale(6);
    const returnNumber = `RET-DUPE-${uniqueSuffix()}`;
    await sales.createSalesReturn(fixture.employeeId, {
      salesId: sale.id,
      returnNumber,
      items: [{ salesItemId: item.id, quantity: 1 }],
    });

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber,
        items: [{ salesItemId: item.id, quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a sales item that belongs to another sale', async () => {
    const { sale } = await completedSale(3);
    const other = await completedSale(3);

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber: `RET-${uniqueSuffix()}`,
        items: [{ salesItemId: other.item.id, quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a return for a cancelled sale', async () => {
    const { sale, item } = await completedSale(3);
    await sales.cancelSale(fixture.employeeId, sale.id);

    await expect(
      sales.createSalesReturn(fixture.employeeId, {
        salesId: sale.id,
        returnNumber: `RET-${uniqueSuffix()}`,
        items: [{ salesItemId: item.id, quantity: 1 }],
      }),
    ).rejects.toThrow('Cannot return items of a cancelled sale');
  });
});

describe('SalesService.cancelSale', () => {
  it('restores the remaining quantity and marks the sale cancelled', async () => {
    await stockedBatch(120, 20);
    const sale = await sales.createSales(fixture.employeeId, salePayload(6));
    const item = await prisma.salesItem.findFirstOrThrow({ where: { salesId: sale.id } });

    await sales.createSalesReturn(fixture.employeeId, {
      salesId: sale.id,
      returnNumber: `RET-${uniqueSuffix()}`,
      items: [{ salesItemId: item.id, quantity: 2 }],
    });

    const cancelled = await sales.cancelSale(fixture.employeeId, sale.id);

    expect(cancelled.status).toBe('CANCELLED');
    const stock = await prisma.inventory.findFirstOrThrow({ where: { batchId: item.batchId } });
    expect(stock.quantity).toBe(20);
    const movements = await prisma.stockMovement.findMany({ where: { type: 'SALE_CANCEL' } });
    expect(movements).toHaveLength(1);
    expect(movements[0].quantity).toBe(4);
  });

  it('refuses to cancel twice', async () => {
    await stockedBatch(120, 20);
    const sale = await sales.createSales(fixture.employeeId, salePayload(2));
    await sales.cancelSale(fixture.employeeId, sale.id);

    await expect(
      sales.cancelSale(fixture.employeeId, sale.id),
    ).rejects.toThrow(`Sale ${sale.id} is already cancelled`);
  });
});
