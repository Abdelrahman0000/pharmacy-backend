import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  CATEGORIES,
  EXISTING_PRODUCT_CATEGORIES,
  NEW_PRODUCTS,
} from './catalog-data.js';

/**
 * Idempotent catalogue seed: therapeutic categories, a category for every
 * product already in the database, and the demo catalogue products with their
 * branch prices, batch and stock.
 *
 * Writes are batched so a run costs a few dozen round trips instead of one per
 * row. Branch prices are written when a product is first created.
 */

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

function branchPrice(base: number, branchIndex: number): string {
  const factor = 1 + 0.03 * branchIndex;

  return (Math.round(base * factor * 2) / 2).toFixed(2);
}

function barcodeFor(index: number): string {
  return (6221000000000 + index + 1).toString();
}

async function main() {
  for (const category of CATEGORIES) {
    await prisma.category.upsert({
      where: { key: category.key },
      update: {
        nameAr: category.nameAr,
        nameEn: category.nameEn,
        description: category.description,
        sortOrder: category.sortOrder,
        isActive: true,
      },
      create: category,
    });
  }

  const categoryIdByKey = new Map(
    (await prisma.category.findMany()).map((category) => [
      category.key,
      category.id,
    ]),
  );

  const existingNames = Object.keys(EXISTING_PRODUCT_CATEGORIES);
  const existingProducts = await prisma.product.findMany({
    where: { name: { in: existingNames } },
    select: { id: true, name: true },
  });
  const existingIdByName = new Map(
    existingProducts.map((product) => [product.name, product.id]),
  );

  const existingLinks = existingProducts.flatMap((product) =>
    (EXISTING_PRODUCT_CATEGORIES[product.name] ?? [])
      .map((key) => categoryIdByKey.get(key))
      .filter((categoryId): categoryId is number => categoryId !== undefined)
      .map((categoryId) => ({ productId: product.id, categoryId })),
  );

  if (existingProducts.length > 0) {
    await prisma.productCategory.deleteMany({
      where: {
        productId: { in: existingProducts.map((product) => product.id) },
      },
    });
  }

  await prisma.productCategory.createMany({
    data: [
      ...new Set(
        existingLinks.map((link) => `${link.productId}:${link.categoryId}`),
      ),
    ].map((key) => {
      const [productId, categoryId] = key.split(':').map(Number);

      return { productId, categoryId };
    }),
    skipDuplicates: true,
  });

  const barcodes = NEW_PRODUCTS.map((_, index) => barcodeFor(index));
  const knownBarcodes = new Set(
    (
      await prisma.product.findMany({
        where: { barcode: { in: barcodes } },
        select: { barcode: true },
      })
    ).map((product) => product.barcode),
  );

  const productIdentity = (product: { activeIngredient: string; strength: string; dosageForm: string; manufacturer: string }) =>
    [product.activeIngredient, product.strength, product.dosageForm, product.manufacturer]
      .map((value) => value.trim().toLocaleLowerCase())
      .join('|');
  const existingIdentities = new Set(
    (await prisma.product.findMany({
      select: { activeIngredient: true, strength: true, dosageForm: true, manufacturer: true },
    })).map(productIdentity),
  );

  const missing = NEW_PRODUCTS.map((item, index) => ({ item, index })).filter(
    ({ item, index }) =>
      !knownBarcodes.has(barcodeFor(index)) && !existingIdentities.has(productIdentity(item)),
  );

  if (missing.length > 0) {
    await prisma.product.createMany({
      data: missing.map(({ item, index }) => ({
        name: item.name,
        activeIngredient: item.activeIngredient,
        barcode: barcodeFor(index),
        strength: item.strength,
        dosageForm: item.dosageForm,
        manufacturer: item.manufacturer,
        requiresPrescription: item.requiresPrescription,
      })),
    });
  }

  const seededProducts = await prisma.product.findMany({
    where: { barcode: { in: barcodes } },
    select: { id: true, barcode: true },
  });
  const idByBarcode = new Map(
    seededProducts.map((product) => [product.barcode as string, product.id]),
  );

  const seededIds = NEW_PRODUCTS.map((_, index) =>
    idByBarcode.get(barcodeFor(index)),
  ).filter((id): id is number => id !== undefined);

  const newLinks = NEW_PRODUCTS.flatMap((item, index) => {
    const productId = idByBarcode.get(barcodeFor(index));

    if (productId === undefined) {
      return [];
    }

    return item.categories
      .map((key) => categoryIdByKey.get(key))
      .filter((categoryId): categoryId is number => categoryId !== undefined)
      .map((categoryId) => ({ productId, categoryId }));
  });

  if (seededIds.length > 0) {
    await prisma.productCategory.deleteMany({
      where: { productId: { in: seededIds } },
    });
  }

  await prisma.productCategory.createMany({
    data: newLinks,
    skipDuplicates: true,
  });

  const branches = await prisma.branch.findMany({
    where: { isActive: true },
    orderBy: { id: 'asc' },
  });

  await prisma.branchProduct.createMany({
    data: NEW_PRODUCTS.flatMap((item, index) => {
      const productId = idByBarcode.get(barcodeFor(index));

      if (productId === undefined) {
        return [];
      }

      return branches.map((branch, branchIndex) => ({
        branchId: branch.id,
        productId,
        sellingPrice: branchPrice(item.price, branchIndex),
      }));
    }),
    skipDuplicates: true,
  });

  await prisma.batch.createMany({
    data: NEW_PRODUCTS.flatMap((item, index) => {
      const productId = idByBarcode.get(barcodeFor(index));

      if (productId === undefined) {
        return [];
      }

      return [
        {
          productId,
          batchNumber: item.batchNumber,
          expiryDate: new Date(item.expiryDate),
        },
      ];
    }),
    skipDuplicates: true,
  });

  const batches = await prisma.batch.findMany({
    where: { productId: { in: seededIds } },
    select: { id: true, productId: true, batchNumber: true },
  });
  const batchIdByProduct = new Map(
    batches.map((batch) => [batch.productId, batch.id]),
  );

  await prisma.inventory.createMany({
    data: NEW_PRODUCTS.flatMap((item, index) => {
      const productId = idByBarcode.get(barcodeFor(index));
      const batchId =
        productId === undefined ? undefined : batchIdByProduct.get(productId);

      if (productId === undefined || batchId === undefined) {
        return [];
      }

      return branches.map((branch) => ({
        branchId: branch.id,
        batchId,
        quantity: item.stock,
      }));
    }),
    skipDuplicates: true,
  });

  const counts = await prisma.category.findMany({
    select: {
      key: true,
      nameAr: true,
      _count: { select: { products: true } },
    },
    orderBy: { sortOrder: 'asc' },
  });

  const missingNames = existingNames.filter(
    (name) => !existingIdByName.has(name),
  );

  console.log(
    `categories: ${CATEGORIES.length}, existing products categorised: ${existingProducts.length}/${existingNames.length}, catalogue products present: ${seededIds.length}/${NEW_PRODUCTS.length}`,
  );

  if (missingNames.length > 0) {
    console.warn(
      `products not found in the database: ${missingNames.join(', ')}`,
    );
  }

  for (const category of counts) {
    console.log(
      `  ${category.key} (${category.nameAr}): ${category._count.products}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
