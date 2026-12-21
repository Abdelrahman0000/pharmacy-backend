import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { TestApplication } from './support/app.js';
import { createTestApplication } from './support/app.js';
import { bearer } from './support/auth.js';
import { createClient, resetDatabase } from './support/database.js';
import { PERMISSIONS, seedBranch, seedStaff } from './support/fixtures.js';
import { httpFor } from './support/orders.js';
import {
  createBranchProduct,
  createCategory,
  createProduct,
  linkCategories,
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

describe('GET /categories', () => {
  it('lists active categories with product counts', async () => {
    const pain = await createCategory(prisma, {
      nameAr: 'مسكن',
      sortOrder: 10,
    });
    const retired = await createCategory(prisma, { isActive: false });
    const product = await createProduct(prisma);
    await linkCategories(prisma, product.id, [pain.id]);

    const response = await http.get('/categories').expect(200);

    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      key: pain.key,
      nameAr: 'مسكن',
      productCount: 1,
    });
    expect(
      response.body.some((item: { key: string }) => item.key === retired.key),
    ).toBe(false);
  });

  it('returns a single category and a 404 for an unknown key', async () => {
    const category = await createCategory(prisma);

    const found = await http.get(`/categories/${category.key}`).expect(200);
    await http.get(`/categories/not-a-category-${uniqueSuffix()}`).expect(404);

    expect(found.body.id).toBe(category.id);
  });

  it('requires a token to create a category', async () => {
    await http
      .post('/categories')
      .send({ key: `new-${uniqueSuffix()}`, nameAr: 'قسم', nameEn: 'Category' })
      .expect(401);
  });

  it('lets a product manager create a category', async () => {
    const staff = await seedStaff(prisma, 'COMPANY_OWNER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS, PERMISSIONS.VIEW_ALL_PRODUCTS],
    });
    const key = `vitamins-${uniqueSuffix()}`;

    const created = await http
      .post('/categories')
      .set(bearer(staff.token))
      .send({ key, nameAr: 'فيتامينات', nameEn: 'Vitamins', sortOrder: 5 })
      .expect(201);

    expect(created.body.key).toBe(key);

    const listed = await http.get('/categories').expect(200);
    expect(listed.body.some((item: { key: string }) => item.key === key)).toBe(
      true,
    );
  });

  it('rejects an unknown field in a category body', async () => {
    const staff = await seedStaff(prisma, 'COMPANY_OWNER', {
      permissions: [PERMISSIONS.MANAGE_PRODUCTS],
    });

    await http
      .post('/categories')
      .set(bearer(staff.token))
      .send({
        key: `extra-${uniqueSuffix()}`,
        nameAr: 'قسم',
        nameEn: 'Category',
        colour: 'red',
      })
      .expect(400);
  });
});

describe('GET /products/filter', () => {
  it('returns a paginated page with facets', async () => {
    const pain = await createCategory(prisma, { sortOrder: 10 });
    const first = await createProduct(prisma, {
      name: 'First',
      manufacturer: 'GSK',
    });
    await createProduct(prisma, { name: 'Second', manufacturer: 'Novartis' });
    await linkCategories(prisma, first.id, [pain.id]);

    const response = await http.get('/products/filter').expect(200);

    expect(response.body.meta).toMatchObject({
      page: 1,
      limit: 12,
      total: 2,
      totalPages: 1,
    });
    expect(response.body.data).toHaveLength(2);
    expect(
      Object.fromEntries(
        response.body.facets.categories.map(
          (item: { key: string; count: number }) => [item.key, item.count],
        ),
      ),
    ).toEqual({ [pain.key]: 1 });
    expect(response.body.facets.manufacturers).toEqual([
      { name: 'GSK', count: 1 },
      { name: 'Novartis', count: 1 },
    ]);
    expect(response.body.data[0].categories).toEqual(expect.any(Array));
  });

  it('filters by category, manufacturer and search term', async () => {
    const pain = await createCategory(prisma);
    const aspirin = await createProduct(prisma, {
      name: 'Aspirin',
      manufacturer: 'Bayer',
    });
    const cream = await createProduct(prisma, {
      name: 'Moisturiser',
      manufacturer: 'Eucerin',
      activeIngredient: 'Urea',
    });
    await linkCategories(prisma, aspirin.id, [pain.id]);
    await linkCategories(prisma, cream.id, [pain.id]);

    const byCategory = await http
      .get('/products/filter')
      .query({ category: pain.key })
      .expect(200);
    const byMaker = await http
      .get('/products/filter')
      .query({ category: pain.key, manufacturer: 'Eucerin' })
      .expect(200);
    const byTerm = await http
      .get('/products/filter')
      .query({ q: 'urea' })
      .expect(200);

    expect(byCategory.body.meta.total).toBe(2);
    expect(
      byMaker.body.data.map((item: { name: string }) => item.name),
    ).toEqual(['Moisturiser']);
    expect(byTerm.body.data.map((item: { name: string }) => item.name)).toEqual(
      ['Moisturiser'],
    );
  });

  it('sorts by price and keeps products without an offer last', async () => {
    const branch = await seedBranch(prisma);
    const cheap = await createProduct(prisma, { name: 'Cheap' });
    const pricey = await createProduct(prisma, { name: 'Pricey' });
    await createProduct(prisma, { name: 'Unpriced' });
    await createBranchProduct(prisma, branch.branchId, cheap.id, {
      sellingPrice: '15.00',
    });
    await createBranchProduct(prisma, branch.branchId, pricey.id, {
      sellingPrice: '90.00',
    });

    const response = await http
      .get('/products/filter')
      .query({ branchId: branch.branchId, sort: 'price-asc' })
      .expect(200);

    expect(
      response.body.data.map((item: { name: string }) => item.name),
    ).toEqual(['Cheap', 'Pricey', 'Unpriced']);
    expect(response.body.data[0].effectivePrice).toBe('15.00');
  });

  it('validates the query', async () => {
    await http.get('/products/filter').query({ limit: 61 }).expect(400);
    await http
      .get('/products/filter')
      .query({ availability: 'inBranch' })
      .expect(400);
    await http.get('/products/filter').query({ sort: 'cheapest' }).expect(400);
    await http
      .get('/products/filter')
      .query({ minPrice: 50, maxPrice: 10 })
      .expect(400);
    await http.get('/products/filter').query({ unknownParam: 'x' }).expect(400);
  });

  it('exposes categories on the public product endpoints', async () => {
    const category = await createCategory(prisma);
    const product = await createProduct(prisma);
    await linkCategories(prisma, product.id, [category.id]);

    const listed = await http.get('/products').expect(200);
    const single = await http.get(`/products/${product.id}`).expect(200);

    expect(
      listed.body[0].categories.map((item: { key: string }) => item.key),
    ).toEqual([category.key]);
    expect(
      single.body.categories.map((item: { key: string }) => item.key),
    ).toEqual([category.key]);
  });
});
