import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { InventoryService } from '../inventory/inventory.service.js';

import { CreateSaleDto } from './dto/create-sale.dto.js';
import { CreateSaleItemDto } from './dto/create-sale-item.dto.js';

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
  ) {}

  private async validateCustomer(
    tx: Prisma.TransactionClient,
    customerId: number,
  ) {
    const customer = await tx.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        isActive: true,
      },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    if (!customer.isActive) {
      throw new BadRequestException('Customer is inactive');
    }
  }

  private async validateBranch(tx: Prisma.TransactionClient, branchId: number) {
    const branch = await tx.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true,
        isActive: true,
      },
    });

    if (!branch) {
      throw new NotFoundException('Branch not found');
    }

    if (!branch.isActive) {
      throw new BadRequestException('Branch is inactive');
    }
  }

  private async validateProducts(
    tx: Prisma.TransactionClient,
    items: CreateSaleItemDto[],
    branchId: number,
  ) {
    if (!items || items.length === 0) {
      throw new BadRequestException('Sale must contain at least one item');
    }

    for (const item of items) {
      if (!Number.isInteger(item.productId) || item.productId <= 0) {
        throw new BadRequestException('Invalid product ID');
      }

      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new BadRequestException(
          `Invalid quantity for product ${item.productId}`,
        );
      }
    }

    const productIds = items.map((item) => item.productId);
    const uniqueProductIds = new Set(productIds);

    if (productIds.length !== uniqueProductIds.size) {
      throw new BadRequestException(
        'Duplicate products are not allowed in the same sale',
      );
    }

    const ids = [...uniqueProductIds];

    const products = await tx.product.findMany({
      where: {
        id: { in: ids },
      },
      select: {
        id: true,
        name: true,
        isActive: true,
      },
    });

    const existingProductIds = new Set(products.map((product) => product.id));

    const missingProductIds = ids.filter((id) => !existingProductIds.has(id));

    const inactiveProducts = products
      .filter((product) => !product.isActive)
      .map((product) => ({
        id: product.id,
        name: product.name,
      }));

    if (missingProductIds.length > 0 || inactiveProducts.length > 0) {
      throw new BadRequestException({
        message: 'Some products cannot be used in this sale',
        missingProductIds,
        inactiveProducts,
      });
    }

    const branchProducts = await tx.branchProduct.findMany({
      where: {
        branchId,
        productId: { in: ids },
      },
      select: {
        productId: true,
        isAvailable: true,
        sellingPrice: true,
      },
    });

    const existingBranchProductIds = new Set(
      branchProducts.map((item) => item.productId),
    );

    const missingBranchProductIds = ids.filter(
      (id) => !existingBranchProductIds.has(id),
    );

    const unavailableBranchProducts = branchProducts
      .filter((item) => !item.isAvailable)
      .map((item) => item.productId);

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

    return branchProducts;
  }

  private async getAvailableInventories(
    tx: Prisma.TransactionClient,
    branchId: number,
    productIds: number[],
  ) {
    return tx.inventory.findMany({
      where: {
        branchId,
        quantity: { gt: 0 },
        batch: {
          productId: { in: productIds },
          expiryDate: { gt: new Date() },
        },
      },
      select: {
        id: true,
        branchId: true,
        batchId: true,
        quantity: true,
        batch: {
          select: {
            productId: true,
            batchNumber: true,
            expiryDate: true,
          },
        },
      },
      orderBy: [{ batch: { expiryDate: 'asc' } }, { batchId: 'asc' }],
    });
  }

  private allocateInventory(
    items: CreateSaleItemDto[],
    inventories: Awaited<ReturnType<SalesService['getAvailableInventories']>>,
  ) {
    const allocatedItems: {
      productId: number;
      batchId: number;
      quantity: number;
    }[] = [];

    for (const item of items) {
      let remainingQuantity = item.quantity;

      const productInventories = inventories.filter(
        (inventory) => inventory.batch.productId === item.productId,
      );

      for (const inventory of productInventories) {
        if (remainingQuantity === 0) {
          break;
        }

        const allocatedQuantity = Math.min(
          remainingQuantity,
          inventory.quantity,
        );

        allocatedItems.push({
          productId: item.productId,
          batchId: inventory.batchId,
          quantity: allocatedQuantity,
        });

        remainingQuantity -= allocatedQuantity;
      }

      if (remainingQuantity > 0) {
        throw new BadRequestException(
          `Insufficient stock for product ${item.productId}. Missing quantity: ${remainingQuantity}`,
        );
      }
    }

    return allocatedItems;
  }

  async createSales(data: CreateSaleDto) {
    let attempts = 0;
    const maxAttempts = 3;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            if (data.customerId != null) {
              await this.validateCustomer(tx, data.customerId);
            }

            await this.validateBranch(tx, data.branchId);

            const branchProducts = await this.validateProducts(
              tx,
              data.items,
              data.branchId,
            );

            const productIds = data.items.map((item) => item.productId);

            const productsById = new Map(
              branchProducts.map((item) => [item.productId, item]),
            );

            const subTotal = data.items.reduce((total, item) => {
              const branchProduct = productsById.get(item.productId);

              if (!branchProduct) {
                throw new BadRequestException(
                  `Product ${item.productId} not found in this branch`,
                );
              }

              return total.add(
                new Prisma.Decimal(branchProduct.sellingPrice).mul(
                  item.quantity,
                ),
              );
            }, new Prisma.Decimal(0));

            const inventories = await this.getAvailableInventories(
              tx,
              data.branchId,
              productIds,
            );

            const allocatedItems = this.allocateInventory(
              data.items,
              inventories,
            );

            const sale = await tx.sales.create({
              data: {
                customerId: data.customerId,
                branchId: data.branchId,
                invoiceNumber: data.invoiceNumber,
                subTotal,
                totalAmount: subTotal,
              },
            });

            for (const item of allocatedItems) {
              await this.inventoryService.stockOutWithTransaction(tx, {
                branchId: data.branchId,
                batchId: item.batchId,
                quantity: item.quantity,
              });
            }

            await tx.salesItem.createMany({
              data: allocatedItems.map((item) => {
                const branchProduct = productsById.get(item.productId);

                if (!branchProduct) {
                  throw new BadRequestException(
                    `Product ${item.productId} not found in this branch`,
                  );
                }

                return {
                  salesId: sale.id,
                  productId: item.productId,
                  batchId: item.batchId,
                  quantity: item.quantity,
                  unitPrice: branchProduct.sellingPrice,
                };
              }),
            });

            return tx.sales.findUniqueOrThrow({
              where: {
                id: sale.id,
              },
              include: {
                items: {
                  include: {
                    product: {
                      select: {
                        id: true,
                        name: true,
                      },
                    },
                  },
                },
              },
            });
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

          if (Array.isArray(target) && target.includes('invoiceNumber')) {
            throw new ConflictException(
              `Invoice number "${data.invoiceNumber}" already exists`,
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
      'Sales transaction failed after maximum retry attempts',
    );
  }
}
