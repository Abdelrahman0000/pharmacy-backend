
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePurchaseItemDto } from './dto/create-purchase-item.dto.js';
import { CreatePurchaseDto } from './dto/create-purchase.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { toZonedTime } from 'date-fns-tz';

@Injectable()
export class PurchasesService {
  constructor(private readonly prisma: PrismaService) {}

  validateExpiryDates(items: CreatePurchaseItemDto[]) {
    const today = toZonedTime(new Date(), 'Africa/Cairo');

    const todayDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );

    const minimumExpiryDate = new Date(todayDate);
    minimumExpiryDate.setDate(minimumExpiryDate.getDate() + 10);

    const expiredItems = items
      .filter((item) => {
        const [year, month, day] = item.expiryDate.split('-').map(Number);
        const expiryDate = new Date(year, month - 1, day);

        return expiryDate <= minimumExpiryDate;
      })
      .map((item) => ({
        productId: item.productId,
        batchNumber: item.batchNumber,
        expiryDate: item.expiryDate,
      }));

    if (expiredItems.length > 0) {
      throw new BadRequestException({
        message: 'Items must have more than 10 days until expiration.',
        expiredItems,
      });
    }
  }

  async validateSupplier(
    tx: Prisma.TransactionClient,
    supplierId: number,
  ) {
    const supplier = await tx.supplier.findUnique({
      where: { id: supplierId },
    });

    if (!supplier) {
      throw new NotFoundException('Invalid supplier');
    }

    if (!supplier.isActive) {
      throw new BadRequestException('Supplier is inactive');
    }

    return supplier;
  }

  async validateBranch(
    tx: Prisma.TransactionClient,
    branchId: number,
  ) {
    const branch = await tx.branch.findUnique({
      where: { id: branchId },
    });

    if (!branch) {
      throw new NotFoundException('Invalid branch');
    }

    if (!branch.isActive) {
      throw new BadRequestException('Branch is inactive');
    }

    return branch;
  }

  async validateProducts(
    tx: Prisma.TransactionClient,
    items: CreatePurchaseItemDto[],
    branchId: number,
  ) {
    const productIds = [...new Set(items.map((item) => item.productId))];

    const products = await tx.product.findMany({
      where: {
        id: { in: productIds },
      },
      select: {
        id: true,
        name: true,
        isActive: true,
      },
    });

    const existingProductIds = new Set(
      products.map((product) => product.id),
    );

    const missingProductIds = productIds.filter(
      (id) => !existingProductIds.has(id),
    );

    const inactiveProducts = products
      .filter((product) => !product.isActive)
      .map((product) => ({
        id: product.id,
        name: product.name,
      }));

    if (missingProductIds.length > 0 || inactiveProducts.length > 0) {
      throw new BadRequestException({
        message: 'Some products cannot be used in this purchase',
        missingProductIds,
        inactiveProducts,
      });
    }

    const branchProducts = await tx.branchProduct.findMany({
      where: {
        branchId,
        productId: { in: productIds },
      },
      select: {
        productId: true,
        isAvailable: true,
      },
    });

    const existingBranchProductIds = new Set(
      branchProducts.map((bp) => bp.productId),
    );

    const missingBranchProductIds = productIds.filter(
      (id) => !existingBranchProductIds.has(id),
    );

    const unavailableBranchProducts = branchProducts
      .filter((bp) => !bp.isAvailable)
      .map((bp) => bp.productId);

    if (
      missingBranchProductIds.length > 0 ||
      unavailableBranchProducts.length > 0
    ) {
      throw new BadRequestException({
        message: 'Some products are not available in this branch',
        missingBranchProductIds,
        unavailableBranchProducts,
      });
    }

    return products;
  }

  async createPurchase(data: CreatePurchaseDto) {
    let attempts = 0;
    const maxAttempts = 3;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await this.validateSupplier(tx, data.supplierId);
            await this.validateBranch(tx, data.branchId);

            this.validateExpiryDates(data.items);

            await this.validateProducts(
              tx,
              data.items,
              data.branchId,
            );

            const countTotalPrice = data.items.reduce(
              (total, item) =>
                total.add(
                  new Prisma.Decimal(item.unitCost).mul(item.quantity),
                ),
              new Prisma.Decimal(0),
            );

            const purchase = await tx.purchase.create({
              data: {
                supplierId: data.supplierId,
                branchId: data.branchId,
                invoiceNumber: data.invoiceNumber,
                totalAmount: countTotalPrice,
                items: {
                  create: data.items.map((item) => ({
                    batchNumber: item.batchNumber,
                    quantity: item.quantity,
                    unitCost: item.unitCost,
                    expiryDate: item.expiryDate,
                    product: {
                      connect: { id: item.productId },
                    },
                  })),
                },
              },
              include: {
                supplier: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                branch: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                items: {
                  include: {
                    product: {
                      select: {
                        id: true,
                        name: true,
                        barcode: true,
                      },
                    },
                  },
                },
              },
            });

            return purchase;
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const target = error.meta?.target;

          if (
            Array.isArray(target) &&
            target.includes('supplierId') &&
            target.includes('invoiceNumber')
          ) {
            throw new ConflictException(
              `Invoice number "${data.invoiceNumber}" already exists for supplier ID ${data.supplierId}`,
            );
          }

          throw new ConflictException(
            'A record with the same unique value already exists',
          );
        }

        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034'
        ) {
          attempts++;
          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Purchase transaction failed after maximum retry attempts',
    );
  }
}
