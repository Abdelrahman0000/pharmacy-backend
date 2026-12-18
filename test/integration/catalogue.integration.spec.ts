import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import { ProductsService } from '../../src/products/products.service.js';
import { BranchesService } from '../../src/branches/branches.service.js';
import { BranchProductsService } from '../../src/branch-products/branch-products.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  createBranch,
  createBranchProduct,
  createProduct,
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();
const products = new ProductsService(prisma as unknown as PrismaService);
const branches = new BranchesService(prisma as unknown as PrismaService);
const branchProducts = new BranchProductsService(prisma as unknown as PrismaService);

beforeEach(async () => {
  await truncateAll(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('ProductsService', () => {
  it('lists only active products for customers', async () => {
    const active = await createProduct(prisma);
    const inactive = await createProduct(prisma, { isActive: false });

    const result = await products.findAll();

    expect(result.map((item) => item.id)).toEqual([active.id]);
    expect(result.some((item) => item.id === inactive.id)).toBe(false);
  });

  it('lists inactive products for staff', async () => {
    const active = await createProduct(prisma);
    const inactive = await createProduct(prisma, { isActive: false });

    const result = await products.findAllForStaff();

    expect(result.map((item) => item.id).sort()).toEqual([active.id, inactive.id].sort());
  });

  it('hides inactive products from the public lookup', async () => {
    const inactive = await createProduct(prisma, { isActive: false });

    await expect(products.findOne(inactive.id)).rejects.toBeInstanceOf(NotFoundException);
    const staffView = await products.findOneForStaff(inactive.id);
    expect(staffView.isActive).toBe(false);
  });

  it('rejects a duplicate barcode', async () => {
    const barcode = `BC-DUPE-${uniqueSuffix()}`;
    await createProduct(prisma, { barcode });

    await expect(
      products.create({
        name: 'Second',
        activeIngredient: 'X',
        barcode,
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
        strength: '1mg',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('allows several products without a barcode', async () => {
    const first = await products.create({
      name: 'No Barcode A',
      activeIngredient: 'X',
      dosageForm: 'Tablet',
      manufacturer: 'Acme',
      strength: '1mg',
    });
    const second = await products.create({
      name: 'No Barcode B',
      activeIngredient: 'X',
      dosageForm: 'Tablet',
      manufacturer: 'Acme',
      strength: '1mg',
    });

    expect(first.barcode).toBeNull();
    expect(second.barcode).toBeNull();
    expect(first.id).not.toBe(second.id);
  });

  it('soft deletes a product and refuses a second deletion', async () => {
    const product = await createProduct(prisma);

    const removed = await products.remove(product.id);

    expect(removed.isActive).toBe(false);
    const stored = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(stored.isActive).toBe(false);
    await expect(products.remove(product.id)).rejects.toBeInstanceOf(ConflictException);
  });

  it('reactivates an inactive product and refuses to reactivate an active one', async () => {
    const product = await createProduct(prisma, { isActive: false });

    const activated = await products.activate(product.id);
    expect(activated.isActive).toBe(true);

    await expect(products.activate(product.id)).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws NotFound when updating a missing product', async () => {
    await expect(products.update(987654, { name: 'Ghost' })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('BranchesService', () => {
  it('separates active and inactive branches', async () => {
    const active = await createBranch(prisma);
    const inactive = await createBranch(prisma, { isActive: false });

    expect((await branches.findAllActive()).map((item) => item.id)).toEqual([active.id]);
    expect((await branches.findAllInactive()).map((item) => item.id)).toEqual([inactive.id]);
  });

  it('hides inactive branches from the public lookup but exposes them to staff', async () => {
    const inactive = await createBranch(prisma, { isActive: false });

    await expect(branches.findOne(inactive.id)).rejects.toBeInstanceOf(NotFoundException);
    const staffView = await branches.findOneIncludingInactive(inactive.id);
    expect(staffView.isActive).toBe(false);
  });

  it('deactivates and reactivates a branch', async () => {
    const branch = await createBranch(prisma);

    const removed = await branches.remove(branch.id);
    expect(removed.isActive).toBe(false);
    await expect(branches.remove(branch.id)).rejects.toBeInstanceOf(ConflictException);

    const activated = await branches.activate(branch.id);
    expect(activated.isActive).toBe(true);
    await expect(branches.activate(branch.id)).rejects.toBeInstanceOf(ConflictException);
  });

  it('throws NotFound for an unknown branch', async () => {
    await expect(branches.findOne(123456)).rejects.toThrow('Branch with ID 123456 not found');
  });
});

describe('BranchProductsService', () => {
  it('only lists products of active branches and active products', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);
    const visible = await createBranchProduct(prisma, branch.id, product.id);

    const inactiveBranch = await createBranch(prisma, { isActive: false });
    const hiddenProduct = await createProduct(prisma);
    await createBranchProduct(prisma, inactiveBranch.id, product.id);
    await createBranchProduct(prisma, branch.id, hiddenProduct.id, { isAvailable: false });

    const result = await branchProducts.findAll();

    expect(result.map((item) => item.id)).toEqual([visible.id]);
  });

  it('rejects a duplicate product for the same branch', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);
    await createBranchProduct(prisma, branch.id, product.id);

    await expect(
      branchProducts.create(
        { branchId: branch.id, productId: product.id, sellingPrice: '12.00' },
        'COMPANY_OWNER',
        [],
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to attach an inactive product', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma, { isActive: false });

    await expect(
      branchProducts.create(
        { branchId: branch.id, productId: product.id, sellingPrice: '12.00' },
        'COMPANY_OWNER',
        [],
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('denies a manager acting on a branch outside their scope', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);

    await expect(
      branchProducts.create(
        { branchId: branch.id, productId: product.id, sellingPrice: '12.00' },
        'BRANCH_MANAGER',
        [999],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('scopes the management listing by branch for non-owner roles', async () => {
    const allowed = await createBranch(prisma);
    const other = await createBranch(prisma);
    const product = await createProduct(prisma);
    const allowedRow = await createBranchProduct(prisma, allowed.id, product.id);
    const otherProduct = await createProduct(prisma);
    await createBranchProduct(prisma, other.id, otherProduct.id);

    const scoped = await branchProducts.findAllForManagement('BRANCH_MANAGER', [allowed.id]);
    const global = await branchProducts.findAllForManagement('COMPANY_OWNER', []);

    expect(scoped.map((item) => item.id)).toEqual([allowedRow.id]);
    expect(global).toHaveLength(2);
  });

  it('rejects an empty update payload', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);
    const row = await createBranchProduct(prisma, branch.id, product.id);

    await expect(branchProducts.update(row.id, {}, 'COMPANY_OWNER', [])).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('updates the selling price and availability', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);
    const row = await createBranchProduct(prisma, branch.id, product.id, { sellingPrice: '10.00' });

    const updated = await branchProducts.update(
      row.id,
      { sellingPrice: '25.50', isAvailable: false },
      'COMPANY_OWNER',
      [],
    );

    expect(Number(updated.sellingPrice)).toBe(25.5);
    expect(updated.isAvailable).toBe(false);
  });

  it('removes the branch product row', async () => {
    const branch = await createBranch(prisma);
    const product = await createProduct(prisma);
    const row = await createBranchProduct(prisma, branch.id, product.id);

    await branchProducts.remove(row.id, 'COMPANY_OWNER', []);

    expect(await prisma.branchProduct.count({ where: { id: row.id } })).toBe(0);
  });
});
