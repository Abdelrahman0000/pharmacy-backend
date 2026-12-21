import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { FilterProductsDto, ProductSort } from './dto/filter-products.dto.js';

const PRODUCT_INCLUDE = {
  categories: {
    include: {
      category: {
        select: {
          id: true,
          key: true,
          nameAr: true,
          nameEn: true,
          imageUrl: true,
          sortOrder: true,
        },
      },
    },
    orderBy: { category: { sortOrder: 'asc' } },
  },
} satisfies Prisma.ProductInclude;

const FILTER_INCLUDE = {
  categories: {
    include: {
      category: {
        select: {
          id: true,
          key: true,
          nameAr: true,
          nameEn: true,
          imageUrl: true,
          sortOrder: true,
        },
      },
    },
    orderBy: { category: { sortOrder: 'asc' } },
  },
  branches: {
    where: { isAvailable: true },
    include: { branch: { select: { id: true, name: true } } },
    orderBy: { branchId: 'asc' },
  },
} satisfies Prisma.ProductInclude;

type ProductRecord = Prisma.ProductGetPayload<{
  include: typeof PRODUCT_INCLUDE;
}>;
type FilteredProductRecord = Prisma.ProductGetPayload<{
  include: typeof FILTER_INCLUDE;
}>;

function present(product: ProductRecord) {
  const { categories, ...rest } = product;

  return { ...rest, categories: categories.map((link) => link.category) };
}

function effectivePrice(
  product: FilteredProductRecord,
  branchId: number | null,
): number | null {
  if (branchId !== null) {
    const offer = product.branches.find((item) => item.branchId === branchId);

    return offer ? Number(offer.sellingPrice) : null;
  }

  if (product.branches.length === 0) {
    return null;
  }

  return Math.min(...product.branches.map((item) => Number(item.sellingPrice)));
}

function presentFiltered(product: FilteredProductRecord, price: number | null) {
  const { categories, branches, ...rest } = product;
  const prices = branches.map((item) => Number(item.sellingPrice));

  return {
    ...rest,
    categories: categories.map((link) => link.category),
    offers: branches.map((item) => ({
      branchProductId: item.id,
      branchId: item.branchId,
      branchName: item.branch.name,
      price: Number(item.sellingPrice).toFixed(2),
    })),
    minPrice: prices.length > 0 ? Math.min(...prices).toFixed(2) : null,
    maxPrice: prices.length > 0 ? Math.max(...prices).toFixed(2) : null,
    effectivePrice: price === null ? null : price.toFixed(2),
  };
}

function compareBy(
  sort: ProductSort,
  left: FilteredProductRecord,
  right: FilteredProductRecord,
  branchId: number | null,
): number {
  if (sort === 'name') {
    return left.name.localeCompare(right.name, 'ar');
  }

  if (sort === 'price-asc' || sort === 'price-desc') {
    const leftPrice = effectivePrice(left, branchId);
    const rightPrice = effectivePrice(right, branchId);

    if (leftPrice === null && rightPrice === null) {
      return left.name.localeCompare(right.name, 'ar');
    }

    if (leftPrice === null) {
      return 1;
    }

    if (rightPrice === null) {
      return -1;
    }

    return sort === 'price-asc'
      ? leftPrice - rightPrice
      : rightPrice - leftPrice;
  }

  const delta = right.createdAt.getTime() - left.createdAt.getTime();

  return delta !== 0 ? delta : left.id - right.id;
}

@Injectable()
export class ProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    const products = await this.prisma.product.findMany({
      where: { isActive: true },
      include: PRODUCT_INCLUDE,
      orderBy: { id: 'asc' },
    });

    return products.map(present);
  }

  async findAllForStaff() {
    const products = await this.prisma.product.findMany({
      include: PRODUCT_INCLUDE,
      orderBy: { id: 'asc' },
    });

    return products.map(present);
  }

  async findOne(id: number) {
    const product = await this.prisma.product.findFirst({
      where: {
        id,
        isActive: true,
      },
      include: PRODUCT_INCLUDE,
    });

    if (!product) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }

    return present(product);
  }

  async findOneForStaff(id: number) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: PRODUCT_INCLUDE,
    });

    if (!product) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }

    return present(product);
  }

  async filter(query: FilterProductsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const sort: ProductSort = query.sort ?? 'newest';
    const branchId = query.branchId ?? null;
    const categoryKeys = query.category ?? [];
    const manufacturers = query.manufacturer ?? [];

    if (query.availability === 'inBranch' && branchId === null) {
      throw new BadRequestException(
        'availability=inBranch requires a branchId',
      );
    }

    if (
      query.minPrice !== undefined &&
      query.maxPrice !== undefined &&
      query.minPrice > query.maxPrice
    ) {
      throw new BadRequestException('minPrice cannot be greater than maxPrice');
    }

    const where: Prisma.ProductWhereInput = { isActive: true };
    const search = query.q?.trim();

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { activeIngredient: { contains: search, mode: 'insensitive' } },
        { manufacturer: { contains: search, mode: 'insensitive' } },
        { barcode: { equals: search } },
      ];
    }

    if (query.prescription === 'true') {
      where.requiresPrescription = true;
    }

    if (query.prescription === 'false') {
      where.requiresPrescription = false;
    }

    if (query.availability === 'inBranch') {
      where.branches = {
        some: { branchId: branchId as number, isAvailable: true },
      };
    }

    if (query.availability === 'anywhere') {
      where.branches = { some: { isAvailable: true } };
    }

    const narrowing: Prisma.ProductWhereInput[] = [];

    if (categoryKeys.length > 0) {
      narrowing.push({
        categories: { some: { category: { key: { in: categoryKeys } } } },
      });
    }

    if (manufacturers.length > 0) {
      narrowing.push({ manufacturer: { in: manufacturers } });
    }

    const [facetRows, categories] = await Promise.all([
      this.prisma.product.findMany({ where, include: FILTER_INCLUDE }),
      this.prisma.category.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { nameAr: 'asc' }],
      }),
    ]);

    const rows =
      narrowing.length === 0
        ? facetRows
        : await this.prisma.product.findMany({
            where: { ...where, AND: narrowing },
            include: FILTER_INCLUDE,
          });

    const categoryCounts = new Map<number, number>();
    const manufacturerCounts = new Map<string, number>();
    let lowestPrice: number | null = null;
    let highestPrice: number | null = null;

    for (const row of facetRows) {
      for (const link of row.categories) {
        categoryCounts.set(
          link.categoryId,
          (categoryCounts.get(link.categoryId) ?? 0) + 1,
        );
      }

      manufacturerCounts.set(
        row.manufacturer,
        (manufacturerCounts.get(row.manufacturer) ?? 0) + 1,
      );

      const price = effectivePrice(row, branchId);

      if (price !== null) {
        lowestPrice =
          lowestPrice === null ? price : Math.min(lowestPrice, price);
        highestPrice =
          highestPrice === null ? price : Math.max(highestPrice, price);
      }
    }

    const matching = rows.filter((row) => {
      if (
        categoryKeys.length > 0 &&
        !row.categories.some((link) => categoryKeys.includes(link.category.key))
      ) {
        return false;
      }

      if (
        manufacturers.length > 0 &&
        !manufacturers.includes(row.manufacturer)
      ) {
        return false;
      }

      if (query.minPrice !== undefined || query.maxPrice !== undefined) {
        const price = effectivePrice(row, branchId);

        if (price === null) {
          return false;
        }

        if (query.minPrice !== undefined && price < query.minPrice) {
          return false;
        }

        if (query.maxPrice !== undefined && price > query.maxPrice) {
          return false;
        }
      }

      return true;
    });

    const sorted = [...matching].sort((left, right) =>
      compareBy(sort, left, right, branchId),
    );
    const start = (page - 1) * limit;

    return {
      data: sorted
        .slice(start, start + limit)
        .map((row) => presentFiltered(row, effectivePrice(row, branchId))),
      meta: {
        page,
        limit,
        total: sorted.length,
        totalPages: sorted.length === 0 ? 0 : Math.ceil(sorted.length / limit),
      },
      facets: {
        categories: categories.map((category) => ({
          key: category.key,
          nameAr: category.nameAr,
          nameEn: category.nameEn,
          count: categoryCounts.get(category.id) ?? 0,
        })),
        manufacturers: [...manufacturerCounts.entries()]
          .map(([name, count]) => ({ name, count }))
          .sort(
            (left, right) =>
              right.count - left.count ||
              left.name.localeCompare(right.name, 'ar'),
          ),
        price: { min: lowestPrice, max: highestPrice },
      },
    };
  }

  async create(data: CreateProductDto) {
    const { categoryIds, ...fields } = data;
    const uniqueCategoryIds = [...new Set(categoryIds ?? [])];

    try {
      const product = await this.prisma.product.create({
        data: {
          ...fields,
          ...(uniqueCategoryIds.length > 0
            ? {
                categories: {
                  create: uniqueCategoryIds.map((categoryId) => ({
                    categoryId,
                  })),
                },
              }
            : {}),
        },
        include: PRODUCT_INCLUDE,
      });

      return present(product);
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async update(id: number, data: UpdateProductDto) {
    await this.findOneForStaff(id);

    const { categoryIds, ...fields } = data;
    const uniqueCategoryIds =
      categoryIds === undefined ? undefined : [...new Set(categoryIds)];

    try {
      const product = await this.prisma.$transaction(async (tx) => {
        if (uniqueCategoryIds !== undefined) {
          await tx.productCategory.deleteMany({ where: { productId: id } });

          if (uniqueCategoryIds.length > 0) {
            await tx.productCategory.createMany({
              data: uniqueCategoryIds.map((categoryId) => ({
                productId: id,
                categoryId,
              })),
            });
          }
        }

        return tx.product.update({
          where: { id },
          data: fields,
          include: PRODUCT_INCLUDE,
        });
      });

      return present(product);
    } catch (error) {
      this.rethrowKnownError(error);
    }
  }

  async remove(id: number) {
    const product = await this.findOneForStaff(id);

    if (!product.isActive) {
      throw new ConflictException(`Product with ID ${id} is already inactive`);
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: { isActive: false },
      include: PRODUCT_INCLUDE,
    });

    return present(updated);
  }

  async activate(id: number) {
    const product = await this.findOneForStaff(id);

    if (product.isActive) {
      throw new ConflictException(`Product with ID ${id} is already active`);
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: { isActive: true },
      include: PRODUCT_INCLUDE,
    });

    return present(updated);
  }

  private rethrowKnownError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        throw new ConflictException(
          'A product with this barcode already exists',
        );
      }

      if (error.code === 'P2003') {
        throw new BadRequestException('Unknown category');
      }
    }

    throw error;
  }
}
