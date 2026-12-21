import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { ProductsService } from '../../src/products/products.service.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';
import { createClient, truncateAll } from './support/database.js';
import {
  createBranch,
  createBranchProduct,
  createCategory,
  createProduct,
  linkCategories,
} from './support/factories.js';

const prisma = createClient();
const products = new ProductsService(prisma as unknown as PrismaService);

type Fixture = {
  branchId: number;
  firstCategoryKey: string;
  secondCategoryKey: string;
};

let fixture: Fixture;

async function buildFixture() {
  const branch = await createBranch(prisma);
  const firstCategory = await createCategory(prisma, { key: 'pain', nameAr: 'مسكنات' });
  const secondCategory = await createCategory(prisma, { key: 'vitamins', nameAr: 'فيتامينات' });

  const cheap = await createProduct(prisma, { name: 'Aaa cheap', manufacturer: 'Acme' });
  const middle = await createProduct(prisma, { name: 'Bbb middle', manufacturer: 'Acme' });
  const expensive = await createProduct(prisma, { name: 'Ccc expensive', manufacturer: 'Other' });

  await linkCategories(prisma, cheap.id, [firstCategory.id]);
  await linkCategories(prisma, middle.id, [secondCategory.id]);
  await linkCategories(prisma, expensive.id, [firstCategory.id]);

  await createBranchProduct(prisma, branch.id, cheap.id, { sellingPrice: '10.00' });
  await createBranchProduct(prisma, branch.id, middle.id, { sellingPrice: '20.00' });
  await createBranchProduct(prisma, branch.id, expensive.id, { sellingPrice: '30.00' });

  fixture = {
    branchId: branch.id,
    firstCategoryKey: firstCategory.key,
    secondCategoryKey: secondCategory.key,
  };
}

function names(result: { data: { name: string }[] }) {
  return result.data.map((product) => product.name);
}

beforeEach(async () => {
  await truncateAll(prisma);
  await buildFixture();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('catalogue filter narrowing', () => {
  it('returns every active product without a filter', async () => {
    const result = await products.filter({});

    expect(result.meta.total).toBe(3);
  });

  it('narrows to a category and keeps the facet counts over the whole catalogue', async () => {
    const result = await products.filter({ category: [fixture.firstCategoryKey] });

    expect(result.meta.total).toBe(2);
    expect(names(result).sort()).toEqual(['Aaa cheap', 'Ccc expensive']);

    const pain = result.facets.categories.find(
      (category) => category.key === fixture.firstCategoryKey,
    );
    const vitamins = result.facets.categories.find(
      (category) => category.key === fixture.secondCategoryKey,
    );

    expect(pain?.count).toBe(2);
    expect(vitamins?.count).toBe(1);
  });

  it('narrows to a manufacturer', async () => {
    const result = await products.filter({ manufacturer: ['Acme'] });

    expect(result.meta.total).toBe(2);
    expect(names(result).sort()).toEqual(['Aaa cheap', 'Bbb middle']);
  });

  it('combines a category with a manufacturer', async () => {
    const result = await products.filter({
      category: [fixture.firstCategoryKey],
      manufacturer: ['Acme'],
    });

    expect(result.meta.total).toBe(1);
    expect(names(result)).toEqual(['Aaa cheap']);
  });

  it('sorts by the branch price and paginates the narrowed set', async () => {
    const ascending = await products.filter({
      branchId: fixture.branchId,
      availability: 'inBranch',
      sort: 'price-asc',
      limit: 2,
      page: 1,
    });

    expect(names(ascending)).toEqual(['Aaa cheap', 'Bbb middle']);
    expect(ascending.meta.total).toBe(3);
    expect(ascending.meta.totalPages).toBe(2);

    const secondPage = await products.filter({
      branchId: fixture.branchId,
      availability: 'inBranch',
      sort: 'price-asc',
      limit: 2,
      page: 2,
    });

    expect(names(secondPage)).toEqual(['Ccc expensive']);
  });

  it('filters by a price range inside the branch', async () => {
    const result = await products.filter({
      branchId: fixture.branchId,
      availability: 'inBranch',
      minPrice: 15,
      maxPrice: 25,
    });

    expect(names(result)).toEqual(['Bbb middle']);
    expect(result.meta.total).toBe(1);
  });
});
