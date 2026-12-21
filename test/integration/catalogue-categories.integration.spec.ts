import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { CategoriesService } from '../../src/categories/categories.service.js';
import { ProductsService } from '../../src/products/products.service.js';
import type { FilterProductsDto } from '../../src/products/dto/filter-products.dto.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  createBranch,
  createBranchProduct,
  createCategory,
  createProduct,
  linkCategories,
  uniqueSuffix,
} from './support/factories.js';

const prisma = createClient();
const categories = new CategoriesService(prisma as unknown as PrismaService);
const products = new ProductsService(prisma as unknown as PrismaService);

function query(overrides: Partial<FilterProductsDto> = {}): FilterProductsDto {
  return overrides as FilterProductsDto;
}

beforeEach(async () => {
  await truncateAll(prisma);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('CategoriesService', () => {
  it('lists active categories and counts only active products', async () => {
    const pain = await createCategory(prisma, {
      nameAr: 'مسكن',
      sortOrder: 10,
    });
    const retired = await createCategory(prisma, { isActive: false });
    const active = await createProduct(prisma);
    const inactive = await createProduct(prisma, { isActive: false });

    await linkCategories(prisma, active.id, [pain.id]);
    await linkCategories(prisma, inactive.id, [pain.id, retired.id]);

    const result = await categories.findAll();

    expect(result.map((item) => item.key)).toEqual([pain.key]);
    expect(result[0].productCount).toBe(1);
  });

  it('returns one category by key with its count', async () => {
    const category = await createCategory(prisma, {
      key: `colon-${uniqueSuffix()}`,
    });
    const product = await createProduct(prisma);
    await linkCategories(prisma, product.id, [category.id]);

    const found = await categories.findOne(category.key);

    expect(found.id).toBe(category.id);
    expect(found.productCount).toBe(1);
  });

  it('reports an unknown category key', async () => {
    await expect(categories.findOne('missing-category')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects a duplicate key', async () => {
    const key = `dupe-${uniqueSuffix()}`;
    await createCategory(prisma, { key });

    await expect(
      categories.create({ key, nameAr: 'مكرر', nameEn: 'Duplicate' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('soft deletes a category and refuses a second deletion', async () => {
    const category = await createCategory(prisma);

    const removed = await categories.remove(category.id);

    expect(removed.isActive).toBe(false);
    await expect(categories.remove(category.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(
      (await categories.findAll()).some((item) => item.id === category.id),
    ).toBe(false);
  });

  it('does not change the key through an update', async () => {
    const category = await createCategory(prisma, {
      key: `stable-${uniqueSuffix()}`,
    });

    const updated = await categories.update(category.id, {
      nameAr: 'اسم جديد',
      sortOrder: 42,
    });

    expect(updated.key).toBe(category.key);
    expect(updated.nameAr).toBe('اسم جديد');
    expect(updated.sortOrder).toBe(42);
  });
});

describe('ProductsService category links', () => {
  it('creates a product with categories and returns them', async () => {
    const pain = await createCategory(prisma, { sortOrder: 10 });
    const fever = await createCategory(prisma, { sortOrder: 20 });

    const product = await products.create({
      name: 'Panadol Extra',
      activeIngredient: 'Paracetamol + Caffeine',
      strength: '500mg / 65mg',
      dosageForm: 'Tablet',
      manufacturer: 'GSK',
      categoryIds: [fever.id, pain.id],
    });

    expect(product.categories.map((item) => item.key).sort()).toEqual(
      [pain.key, fever.key].sort(),
    );
  });

  it('rejects an unknown category id', async () => {
    await expect(
      products.create({
        name: 'No Category',
        activeIngredient: 'X',
        strength: '1mg',
        dosageForm: 'Tablet',
        manufacturer: 'Acme',
        categoryIds: [999_999],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('replaces categories on update and keeps them when categoryIds is omitted', async () => {
    const pain = await createCategory(prisma);
    const fever = await createCategory(prisma);
    const product = await products.create({
      name: 'Brufen',
      activeIngredient: 'Ibuprofen',
      strength: '400mg',
      dosageForm: 'Tablet',
      manufacturer: 'Abbott',
      categoryIds: [pain.id],
    });

    const replaced = await products.update(product.id, {
      categoryIds: [fever.id],
    });

    expect(replaced.categories.map((item) => item.id)).toEqual([fever.id]);

    const renamed = await products.update(product.id, { name: 'Brufen 400' });

    expect(renamed.categories.map((item) => item.id)).toEqual([fever.id]);
  });

  it('includes categories in the public listing and lookup', async () => {
    const category = await createCategory(prisma);
    const product = await products.create({
      name: 'Zyrtec',
      activeIngredient: 'Cetirizine',
      strength: '10mg',
      dosageForm: 'Tablet',
      manufacturer: 'UCB',
      categoryIds: [category.id],
    });

    const listed = await products.findAll();
    const found = await products.findOne(product.id);

    expect(listed[0].categories.map((item) => item.key)).toEqual([
      category.key,
    ]);
    expect(found.categories.map((item) => item.key)).toEqual([category.key]);
  });
});

describe('ProductsService.filter', () => {
  it('filters by category key', async () => {
    const pain = await createCategory(prisma);
    const other = await createCategory(prisma);
    const aspirin = await createProduct(prisma, { name: 'Aspirin' });
    const syrup = await createProduct(prisma, { name: 'Syrup' });
    await linkCategories(prisma, aspirin.id, [pain.id]);
    await linkCategories(prisma, syrup.id, [other.id]);

    const result = await products.filter(query({ category: [pain.key] }));

    expect(result.data.map((item) => item.name)).toEqual(['Aspirin']);
    expect(result.meta.total).toBe(1);
  });

  it('filters by manufacturer and by search term', async () => {
    await createProduct(prisma, { name: 'Alpha', manufacturer: 'GSK' });
    await createProduct(prisma, {
      name: 'Beta',
      manufacturer: 'Novartis',
      activeIngredient: 'Diclofenac',
    });

    const byMaker = await products.filter(query({ manufacturer: ['GSK'] }));
    const byTerm = await products.filter(query({ q: 'diclofenac' }));

    expect(byMaker.data.map((item) => item.name)).toEqual(['Alpha']);
    expect(byTerm.data.map((item) => item.name)).toEqual(['Beta']);
  });

  it('filters by prescription requirement', async () => {
    await createProduct(prisma, { name: 'OTC' });
    await createProduct(prisma, { name: 'Rx', requiresPrescription: true });

    const result = await products.filter(query({ prescription: 'true' }));

    expect(result.data.map((item) => item.name)).toEqual(['Rx']);
  });

  it('requires a branch for the in-branch availability filter', async () => {
    await expect(
      products.filter(query({ availability: 'inBranch' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps only products available in the selected branch', async () => {
    const branch = await createBranch(prisma);
    const stocked = await createProduct(prisma, { name: 'Stocked' });
    await createProduct(prisma, { name: 'Missing' });
    await createBranchProduct(prisma, branch.id, stocked.id);

    const result = await products.filter(
      query({ availability: 'inBranch', branchId: branch.id }),
    );

    expect(result.data.map((item) => item.name)).toEqual(['Stocked']);
  });

  it('sorts and filters by the price of the selected branch', async () => {
    const branch = await createBranch(prisma);
    const cheap = await createProduct(prisma, { name: 'Cheap' });
    const pricey = await createProduct(prisma, { name: 'Pricey' });
    await createBranchProduct(prisma, branch.id, cheap.id, {
      sellingPrice: '20.00',
    });
    await createBranchProduct(prisma, branch.id, pricey.id, {
      sellingPrice: '80.00',
    });

    const ascending = await products.filter(
      query({ branchId: branch.id, sort: 'price-asc' }),
    );
    const bounded = await products.filter(
      query({ branchId: branch.id, minPrice: 30, maxPrice: 100 }),
    );

    expect(ascending.data.map((item) => item.name)).toEqual([
      'Cheap',
      'Pricey',
    ]);
    expect(ascending.data[0].effectivePrice).toBe('20.00');
    expect(bounded.data.map((item) => item.name)).toEqual(['Pricey']);
  });

  it('rejects a price range where the minimum is above the maximum', async () => {
    await expect(
      products.filter(query({ minPrice: 100, maxPrice: 10 })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('paginates and reports the total', async () => {
    for (let index = 0; index < 5; index += 1) {
      await createProduct(prisma, { name: `Product ${index}` });
    }

    const firstPage = await products.filter(query({ limit: 2, page: 1 }));
    const lastPage = await products.filter(query({ limit: 2, page: 3 }));

    expect(firstPage.data).toHaveLength(2);
    expect(firstPage.meta).toEqual({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
    expect(lastPage.data).toHaveLength(1);
  });

  it('counts facets before the category and manufacturer selections', async () => {
    const pain = await createCategory(prisma, { sortOrder: 10 });
    const fever = await createCategory(prisma, { sortOrder: 20 });
    const first = await createProduct(prisma, {
      name: 'First',
      manufacturer: 'GSK',
    });
    const second = await createProduct(prisma, {
      name: 'Second',
      manufacturer: 'GSK',
    });
    const third = await createProduct(prisma, {
      name: 'Third',
      manufacturer: 'Novartis',
    });
    await linkCategories(prisma, first.id, [pain.id]);
    await linkCategories(prisma, second.id, [pain.id, fever.id]);
    await linkCategories(prisma, third.id, [fever.id]);

    const result = await products.filter(query({ category: [pain.key] }));

    expect(result.data).toHaveLength(2);
    expect(
      Object.fromEntries(
        result.facets.categories.map((item) => [item.key, item.count]),
      ),
    ).toEqual({ [pain.key]: 2, [fever.key]: 2 });
    expect(result.facets.manufacturers).toEqual([
      { name: 'GSK', count: 2 },
      { name: 'Novartis', count: 1 },
    ]);
  });
});
