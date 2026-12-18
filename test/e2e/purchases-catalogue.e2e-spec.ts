import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import {
  PERMISSIONS,
  seedBranch,
  seedCustomer,
  seedStaff,
  seedStock,
} from './support/fixtures.js';
import { httpFor } from './support/orders.js';
import {
  cairoDateString,
  createBranchProduct,
  createProduct,
  createSupplier,
  uniqueSuffix,
} from '../integration/support/factories.js';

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

function cairoDateIn(days: number): string {
  return cairoDateString(new Date(Date.now() + days * 86_400_000));
}

async function purchasingStaff(branchId: number) {
  return seedStaff(prisma, 'BRANCH_MANAGER', {
    branchId,
    permissions: [
      PERMISSIONS.VIEW_PURCHASES,
      PERMISSIONS.CREATE_PURCHASES,
      PERMISSIONS.UPDATE_PURCHASES,
      PERMISSIONS.APPROVE_PURCHASES,
      PERMISSIONS.CANCEL_PURCHASES,
      PERMISSIONS.VIEW_SUPPLIERS,
      PERMISSIONS.MANAGE_SUPPLIERS,
    ],
  });
}

function purchasePayload(
  branchId: number,
  supplierId: number,
  productId: number,
  overrides: { expiryInDays?: number; quantity?: number; unitCost?: number } = {},
) {
  return {
    supplierId,
    branchId,
    invoiceNumber: `INV-${uniqueSuffix()}`,
    items: [
      {
        productId,
        quantity: overrides.quantity ?? 10,
        unitCost: overrides.unitCost ?? 5,
        batchNumber: `B-${uniqueSuffix()}`,
        expiryDate: cairoDateIn(overrides.expiryInDays ?? 365),
      },
    ],
  };
}

describe('E2E suppliers', () => {
  it('creates, reads, updates and deactivates a supplier', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);

    const created = await http
      .post('/suppliers')
      .set(bearer(staff.token))
      .send({ name: 'Acme Pharma', phone: '+201234567890', email: 'acme@example.com' })
      .expect(201);

    await http
      .get(`/suppliers/${created.body.id}`)
      .set(bearer(staff.token))
      .expect(200);

    const updated = await http
      .patch(`/suppliers/${created.body.id}`)
      .set(bearer(staff.token))
      .send({ address: 'Industrial Zone' })
      .expect(200);

    expect(updated.body.address).toBe('Industrial Zone');

    await http.delete(`/suppliers/${created.body.id}`).set(bearer(staff.token)).expect(200);

    const stored = await prisma.supplier.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });
    expect(stored.isActive).toBe(false);
  });

  it('rejects a supplier with an invalid email', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);

    const response = await http
      .post('/suppliers')
      .set(bearer(staff.token))
      .send({ name: 'Bad Email', phone: '+201234567890', email: 'not-an-email' });

    expect(response.status).toBe(400);
    expect(await prisma.supplier.count()).toBe(0);
  });

  it('denies supplier management to a customer', async () => {
    const customer = await seedCustomer(prisma);

    await http.get('/suppliers').set(bearer(customer.token)).expect(403);
    await http
      .post('/suppliers')
      .set(bearer(customer.token))
      .send({ name: 'Nope', phone: '+201234567890' })
      .expect(403);
  });
});

describe('E2E purchases: creation', () => {
  it('creates a PENDING purchase without touching stock', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    expect(created.body.status).toBe('DRAFT');
    expect(created.body.items).toHaveLength(1);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(5);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it('rejects items expiring within the ten day window', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(
        purchasePayload(branch.branchId, supplier.id, stock.productId, {
          expiryInDays: 5,
        }),
      );

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      'Items must have more than 10 days until expiration.',
    );
    expect(await prisma.purchase.count()).toBe(0);
  });

  it('rejects an inactive supplier', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    await prisma.supplier.update({
      where: { id: supplier.id },
      data: { isActive: false },
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId));

    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Supplier is inactive');
    expect(await prisma.purchase.count()).toBe(0);
  });

  it('rejects an inactive branch', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    await prisma.branch.update({
      where: { id: branch.branchId },
      data: { isActive: false },
    });

    const response = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId));

    expect(response.status).toBe(403);
    expect(await prisma.purchase.count()).toBe(0);
  });

  it('rejects a purchase for a product the branch does not offer', async () => {
    const branch = await seedBranch(prisma);
    const otherBranch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const foreign = await seedStock(prisma, otherBranch.branchId, { quantity: 5 });

    const response = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, foreign.productId));

    expect(response.status).toBe(400);
    expect(await prisma.purchase.count()).toBe(0);
  });

  it('rejects an empty item list', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);

    const response = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send({
        supplierId: supplier.id,
        branchId: branch.branchId,
        invoiceNumber: `INV-${uniqueSuffix()}`,
        items: [],
      });

    expect(response.status).toBe(400);
  });

  it('denies creation without the create permission', async () => {
    const branch = await seedBranch(prisma);
    const viewer = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_PURCHASES],
    });
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    await http
      .post('/purchases')
      .set(bearer(viewer.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(403);

    expect(await prisma.purchase.count()).toBe(0);
  });
});

describe('E2E purchases: approval', () => {
  it('approves a purchase, creates the batch, stocks inventory and records a movement', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(
        purchasePayload(branch.branchId, supplier.id, stock.productId, {
          quantity: 10,
        }),
      )
      .expect(201);

    const approved = await http
      .post(`/purchases/${created.body.id}/approve`)
      .set(bearer(staff.token));

    expect(approved.status).toBe(201);

    const purchase = await prisma.purchase.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { status: true },
    });
    expect(purchase.status).toBe('APPROVED');

    const batches = await prisma.batch.count({
      where: { productId: stock.productId },
    });
    expect(batches).toBe(2);

    const totalQuantity = await prisma.inventory.aggregate({
      where: { branchId: branch.branchId },
      _sum: { quantity: true },
    });
    expect(totalQuantity._sum.quantity).toBe(15);

    const movements = await prisma.stockMovement.findMany({
      where: { type: 'STOCK_IN' },
      select: { quantity: true },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0].quantity).toBe(10);
  });

  it('refuses a second approval of the same purchase', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    await http
      .post(`/purchases/${created.body.id}/approve`)
      .set(bearer(staff.token))
      .expect((response) => {
        expect(response.status).toBe(201);
      });

    const again = await http
      .post(`/purchases/${created.body.id}/approve`)
      .set(bearer(staff.token));

    expect(again.status).toBe(409);

    const totalQuantity = await prisma.inventory.aggregate({
      where: { branchId: branch.branchId },
      _sum: { quantity: true },
    });
    expect(totalQuantity._sum.quantity).toBe(15);
  });

  it('denies approval without the approve permission', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    const viewer = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_PURCHASES],
    });

    await http
      .post(`/purchases/${created.body.id}/approve`)
      .set(bearer(viewer.token))
      .expect(403);

    const purchase = await prisma.purchase.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { status: true },
    });
    expect(purchase.status).toBe('DRAFT');
  });
});

describe('E2E purchases: cancellation and listing', () => {
  it('cancels a pending purchase and keeps stock unchanged', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    const cancelled = await http
      .delete(`/purchases/${created.body.id}`)
      .set(bearer(staff.token));

    expect(cancelled.status).toBe(200);

    expect(await prisma.purchase.count()).toBe(0);
    expect(await prisma.purchaseItem.count()).toBe(0);

    const inventory = await prisma.inventory.findUniqueOrThrow({
      where: { id: stock.inventoryId },
      select: { quantity: true },
    });
    expect(inventory.quantity).toBe(5);
  });

  it('refuses to approve a cancelled purchase', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const created = await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    await http.delete(`/purchases/${created.body.id}`).set(bearer(staff.token));

    const response = await http
      .post(`/purchases/${created.body.id}/approve`)
      .set(bearer(staff.token));

    expect(response.status).toBe(404);
  });

  it('lists purchases scoped to the actor branches with filters', async () => {
    const branch = await seedBranch(prisma);
    const otherBranch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);
    const supplier = await createSupplier(prisma);
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    await http
      .post('/purchases')
      .set(bearer(staff.token))
      .send(purchasePayload(branch.branchId, supplier.id, stock.productId))
      .expect(201);

    const list = await http.get('/purchases').set(bearer(staff.token)).expect(200);

    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].branch.id).toBe(branch.branchId);
    expect(list.body.meta.total).toBe(1);

    await http
      .get(`/purchases?branchId=${otherBranch.branchId}`)
      .set(bearer(staff.token))
      .expect(403);

    const filtered = await http
      .get('/purchases?status=DRAFT')
      .set(bearer(staff.token))
      .expect(200);

    expect(filtered.body.data).toHaveLength(1);

    const empty = await http
      .get('/purchases?status=APPROVED')
      .set(bearer(staff.token))
      .expect(200);

    expect(empty.body.data).toHaveLength(0);
  });

  it('returns 404 for an unknown purchase', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);

    await http.get('/purchases/999999').set(bearer(staff.token)).expect(404);
  });

  it('rejects a reversed date range filter', async () => {
    const branch = await seedBranch(prisma);
    const staff = await purchasingStaff(branch.branchId);

    const response = await http
      .get('/purchases?startDate=2026-12-31&endDate=2026-01-01')
      .set(bearer(staff.token));

    expect(response.status).toBe(400);
  });
});

describe('E2E catalogue: products', () => {
  it('creates a product and prevents duplicate barcodes', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS, PERMISSIONS.VIEW_ALL_PRODUCTS],
    });

    const payload = {
      name: 'Paracetamol 500mg',
      barcode: `BC-${uniqueSuffix()}`,
      activeIngredient: 'Paracetamol',
      strength: '500mg',
      dosageForm: 'Tablet',
      manufacturer: 'Acme',
    };

    const created = await http
      .post('/products')
      .set(bearer(staff.token))
      .send(payload)
      .expect(201);

    expect(created.body.name).toBe(payload.name);

    const duplicate = await http
      .post('/products')
      .set(bearer(staff.token))
      .send({ ...payload, name: 'Other Name' });

    expect(duplicate.status).toBe(409);
    expect(await prisma.product.count()).toBe(1);

    expect(branch.branchId).toBeGreaterThan(0);
  });

  it('rejects whitespace-only product fields', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS],
    });

    const response = await http
      .post('/products')
      .set(bearer(staff.token))
      .send({
        name: '   ',
        activeIngredient: 'X',
        strength: '1mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
      });

    expect(response.status).toBe(400);
    expect(await prisma.product.count()).toBe(0);
  });

  it('soft deletes a product and reactivates it', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS],
    });

    const created = await http
      .post('/products')
      .set(bearer(staff.token))
      .send({
        name: 'Soft Delete Me',
        activeIngredient: 'X',
        strength: '1mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
      })
      .expect(201);

    await http.delete(`/products/${created.body.id}`).set(bearer(staff.token)).expect(200);

    const deleted = await prisma.product.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });
    expect(deleted.isActive).toBe(false);

    await http
      .patch(`/products/${created.body.id}/activate`)
      .set(bearer(staff.token))
      .expect(200);

    const restored = await prisma.product.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });
    expect(restored.isActive).toBe(true);
  });

  it('hides soft-deleted products from the public catalogue', async () => {
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS],
    });

    const created = await http
      .post('/products')
      .set(bearer(staff.token))
      .send({
        name: 'Hidden Product',
        activeIngredient: 'X',
        strength: '1mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
      })
      .expect(201);

    await http.delete(`/products/${created.body.id}`).set(bearer(staff.token)).expect(200);

    const publicList = await http.get('/products').expect(200);
    const publicRows = Array.isArray(publicList.body)
      ? publicList.body
      : publicList.body.data;

    expect(publicRows.map((product: { id: number }) => product.id)).not.toContain(
      created.body.id,
    );
  });

  it('returns 404 for an unknown product', async () => {
    await http.get('/products/999999').expect(404);
  });
});

describe('E2E catalogue: branches', () => {
  it('creates, updates and deactivates a branch', async () => {
    const staff = await seedStaff(prisma, 'COMPANY_OWNER', {
      assignBranch: false,
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });

    const created = await http
      .post('/branches')
      .set(bearer(staff.token))
      .send({ name: `Branch ${uniqueSuffix()}`, address: 'Somewhere', deliveryEnabled: true })
      .expect(201);

    const updated = await http
      .put(`/branches/${created.body.id}`)
      .set(bearer(staff.token))
      .send({ address: 'Elsewhere' })
      .expect(200);

    expect(updated.body.address).toBe('Elsewhere');

    await http
      .delete(`/branches/${created.body.id}`)
      .set(bearer(staff.token))
      .expect(200);

    const stored = await prisma.branch.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });
    expect(stored.isActive).toBe(false);

    await http
      .patch(`/branches/${created.body.id}/activate`)
      .set(bearer(staff.token))
      .expect(200);

    const restored = await prisma.branch.findUniqueOrThrow({
      where: { id: created.body.id },
      select: { isActive: true },
    });
    expect(restored.isActive).toBe(true);
  });

  it('hides inactive branches from the public list', async () => {
    const staff = await seedStaff(prisma, 'COMPANY_OWNER', {
      assignBranch: false,
      permissions: [PERMISSIONS.MANAGE_BRANCHES],
    });

    const created = await http
      .post('/branches')
      .set(bearer(staff.token))
      .send({ name: `Branch ${uniqueSuffix()}`, address: 'Somewhere' })
      .expect(201);

    await http.delete(`/branches/${created.body.id}`).set(bearer(staff.token)).expect(200);

    const publicList = await http.get('/branches').expect(200);
    const publicRows = Array.isArray(publicList.body)
      ? publicList.body
      : publicList.body.data;

    expect(publicRows.map((branch: { id: number }) => branch.id)).not.toContain(
      created.body.id,
    );

    const inactive = await http
      .get('/branches/inactive')
      .set(bearer(staff.token))
      .expect(200);

    const inactiveRows = Array.isArray(inactive.body) ? inactive.body : inactive.body.data;
    expect(inactiveRows.map((branch: { id: number }) => branch.id)).toContain(
      created.body.id,
    );
  });

  it('denies branch creation to a branch manager without the permission', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    await http
      .post('/branches')
      .set(bearer(staff.token))
      .send({ name: 'Nope', address: 'Nope' })
      .expect(403);

    expect(await prisma.branch.count()).toBe(1);
  });
});

describe('E2E catalogue: branch products', () => {
  it('adds a product to a branch and toggles availability', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const product = await createProduct(prisma);

    const created = await http
      .post('/branch-products')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        productId: product.id,
        sellingPrice: 25,
        isAvailable: false,
      })
      .expect(201);

    expect(created.body.isAvailable).toBe(false);

    const updated = await http
      .put(`/branch-products/${created.body.id}`)
      .set(bearer(staff.token))
      .send({ isAvailable: true, sellingPrice: 30 })
      .expect(200);

    expect(updated.body.isAvailable).toBe(true);
    expect(Number(updated.body.sellingPrice)).toBe(30);
  });

  it('rejects a duplicate branch product', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const response = await http
      .post('/branch-products')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        productId: stock.productId,
        sellingPrice: 25,
        isAvailable: true,
      });

    expect(response.status).toBe(409);
    expect(
      await prisma.branchProduct.count({
        where: { branchId: branch.branchId, productId: stock.productId },
      }),
    ).toBe(1);
  });

  it('rejects a negative selling price', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const otherBranch = await seedBranch(prisma);
    const stock = await seedStock(prisma, otherBranch.branchId, { quantity: 5 });

    const response = await http
      .post('/branch-products')
      .set(bearer(staff.token))
      .send({
        branchId: branch.branchId,
        productId: stock.productId,
        sellingPrice: -1,
        isAvailable: true,
      });

    expect(response.status).toBe(400);
  });

  it('removes a branch product', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const stock = await seedStock(prisma, branch.branchId, { quantity: 5 });

    const row = await prisma.branchProduct.findFirstOrThrow({
      where: { branchId: branch.branchId, productId: stock.productId },
      select: { id: true },
    });

    await http
      .delete(`/branch-products/${row.id}`)
      .set(bearer(staff.token))
      .expect(200);

    expect(
      await prisma.branchProduct.count({
        where: { branchId: branch.branchId, productId: stock.productId },
      }),
    ).toBe(0);
  });
});

describe('E2E catalogue: users', () => {
  it('lists users only for permitted staff', async () => {
    const branch = await seedBranch(prisma);
    const admin = await seedStaff(prisma, 'COMPANY_OWNER', {
      assignBranch: false,
      permissions: [PERMISSIONS.VIEW_USERS, PERMISSIONS.VIEW_USER_DETAILS],
    });
    const cashier = await seedStaff(prisma, 'EMPLOYEE', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.VIEW_ORDERS],
    });

    const list = await http.get('/users').set(bearer(admin.token)).expect(200);
    const rows = Array.isArray(list.body) ? list.body : list.body.data;

    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((user: { password?: string }) => user.password === undefined)).toBe(
      true,
    );

    await http.get('/users').set(bearer(cashier.token)).expect(403);
  });

  it('returns the caller profile without sensitive fields', async () => {
    const customer = await seedCustomer(prisma);

    const response = await http.get('/users/me').set(bearer(customer.token)).expect(200);

    expect(response.body.email).toBe(customer.email);
    expect(response.body).not.toHaveProperty('password');
    expect(response.body).not.toHaveProperty('emailVerificationTokens');
  });
});

describe('E2E catalogue: branch products cross-branch isolation', () => {
  it('refuses to add a branch product to a branch the actor cannot access', async () => {
    const branch = await seedBranch(prisma);
    const other = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const stock = await seedStock(prisma, other.branchId, { quantity: 5 });

    const response = await http
      .post('/branch-products')
      .set(bearer(staff.token))
      .send({
        branchId: other.branchId,
        productId: stock.productId,
        sellingPrice: 25,
        isAvailable: true,
      });

    expect(response.status).toBe(403);
  });

  it('prices its own branch product even when another branch stocks the product', async () => {
    const branch = await seedBranch(prisma);
    const staff = await seedStaff(prisma, 'BRANCH_MANAGER', {
      branchId: branch.branchId,
      permissions: [PERMISSIONS.MANAGE_BRANCH_PRODUCTS],
    });
    const otherBranch = await seedBranch(prisma);
    const foreign = await seedStock(prisma, otherBranch.branchId, { quantity: 5 });

    await createBranchProduct(prisma, branch.branchId, foreign.productId, {
      sellingPrice: '10.00',
      isAvailable: true,
    });

    const row = await prisma.branchProduct.findFirstOrThrow({
      where: { branchId: branch.branchId, productId: foreign.productId },
      select: { id: true },
    });

    const response = await http
      .put(`/branch-products/${row.id}`)
      .set(bearer(staff.token))
      .send({ sellingPrice: 99 });

    expect(response.status).toBe(200);

    const updated = await prisma.branchProduct.findUniqueOrThrow({
      where: { id: row.id },
      select: { sellingPrice: true, branchId: true },
    });

    expect(updated.branchId).toBe(branch.branchId);
    expect(Number(updated.sellingPrice)).toBe(99);
  });
});
