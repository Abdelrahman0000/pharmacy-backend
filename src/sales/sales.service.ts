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
import { CreateSaleReturnDto } from './dto/create-sales-return.dto.js';
import { CreateSaleReturnItemDto } from './dto/create-sale-return-item.dto.js';
import { GetSaleDto } from './dto/get-sale.dto.js';
import { GetSaleReturnDto } from './dto/get-sale-reaturn.dto.js';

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

  async findSaleById(id: number, tx?: Prisma.TransactionClient) {
    const client = tx ?? this.prisma;

    const sale = await client.sales.findUnique({
      where: { id },
      include: {
        customer: {
          select: {
            id: true,
            name: true,
            phone: true,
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
              },
            },
            batch: {
              select: {
                id: true,
                batchNumber: true,
              },
            },
          },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException(`Sale ${id} not found`);
    }

    return sale;
  }

  private async ExistingReturnItemsInSales(
    tx: Prisma.TransactionClient,
    salesId: number,
    data: CreateSaleReturnItemDto,
  ) {
    if (
      !data ||
      !Number.isInteger(data.salesItemId) ||
      data.salesItemId <= 0 ||
      !Number.isInteger(data.quantity) ||
      data.quantity <= 0
    ) {
      throw new BadRequestException('Enter valid item data');
    }

    const saleItem = await tx.salesItem.findFirst({
      where: {
        id: data.salesItemId,
        salesId,
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
          },
        },
        batch: {
          select: {
            id: true,
            batchNumber: true,
          },
        },
      },
    });

    if (!saleItem) {
      throw new BadRequestException(
        `Sales item with ID ${data.salesItemId} does not belong to sale ${salesId}`,
      );
    }

    const returned = await tx.salesReturnItem.aggregate({
      where: {
        salesItemId: data.salesItemId,
      },
      _sum: {
        quantity: true,
      },
    });

    const returnedQuantity = returned._sum.quantity ?? 0;
    const remaining = saleItem.quantity - returnedQuantity;

    if (data.quantity > remaining) {
      throw new BadRequestException({
        message: `Cannot return ${data.quantity} units of ${saleItem.product.name}`,
        productId: saleItem.product.id,
        productName: saleItem.product.name,
        soldQuantity: saleItem.quantity,
        returnedQuantity,
        remainingQuantity: remaining,
        requestedQuantity: data.quantity,
      });
    }

    return saleItem;
  }

  async createSalesReturn(data: CreateSaleReturnDto) {
    if (!data.items || data.items.length === 0) {
      throw new BadRequestException(
        'Sales return must contain at least one item',
      );
    }

    const salesItemIds = data.items.map((item) => item.salesItemId);

    if (new Set(salesItemIds).size !== salesItemIds.length) {
      throw new BadRequestException(
        'Duplicate sales items are not allowed in the same return',
      );
    }

    let attempts = 0;
    const maxAttempts = 3;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const sale = await this.findSaleById(data.salesId, tx);

            if (sale.status !== 'COMPLETED') {
              throw new BadRequestException(
                'Cannot return items of a cancelled sale',
              );
            }

            const saleReturn = await tx.salesReturn.create({
              data: {
                salesId: sale.id,
                returnNumber: data.returnNumber,
              },
            });

            let totalAmount = new Prisma.Decimal(0);

            for (const item of data.items) {
              const saleItem = await this.ExistingReturnItemsInSales(
                tx,
                data.salesId,
                item,
              );

              await tx.salesReturnItem.create({
                data: {
                  salesReturnId: saleReturn.id,
                  salesItemId: saleItem.id,
                  quantity: item.quantity,
                  unitPrice: saleItem.unitPrice,
                },
              });

              totalAmount = totalAmount.plus(
                saleItem.unitPrice.mul(item.quantity),
              );

              const inventory = await tx.inventory.findUnique({
                where: {
                  branchId_batchId: {
                    branchId: sale.branchId,
                    batchId: saleItem.batchId,
                  },
                },
              });

              if (!inventory) {
                throw new NotFoundException(
                  `Inventory not found for batch ${saleItem.batchId}`,
                );
              }

              const quantityAfter = inventory.quantity + item.quantity;

              await tx.inventory.update({
                where: {
                  id: inventory.id,
                },
                data: {
                  quantity: quantityAfter,
                },
              });

              await tx.stockMovement.create({
                data: {
                  inventoryId: inventory.id,
                  type: 'STOCK_RETURN',
                  quantity: item.quantity,
                  quantityBefore: inventory.quantity,
                  quantityAfter,
                },
              });
            }

            return tx.salesReturn.update({
              where: {
                id: saleReturn.id,
              },
              data: {
                totalAmount,
              },
              include: {
                items: {
                  include: {
                    salesItem: {
                      include: {
                        product: {
                          select: {
                            id: true,
                            name: true,
                          },
                        },
                        batch: {
                          select: {
                            id: true,
                            batchNumber: true,
                          },
                        },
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

          if (Array.isArray(target) && target.includes('returnNumber')) {
            throw new ConflictException(
              `Return number "${data.returnNumber}" already exists`,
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
      'Sales return transaction failed after maximum retry attempts',
    );
  }
  async findAllSales(data: GetSaleDto) {
    const where: Prisma.SalesWhereInput = {};

    if (data.customerId !== undefined) {
      where.customerId = data.customerId;
    }

    if (data.branchId !== undefined) {
      where.branchId = data.branchId;
    }

    if (data.invoiceNumber) {
      where.invoiceNumber = data.invoiceNumber;
    }

    if (data.status) {
      where.status = data.status;
    }

    if (data.startDate) {
      where.createdAt = {
        gte: new Date(data.startDate),
      };
    }

    const skip = (data.page - 1) * data.limit;

    const [sales, total] = await this.prisma.$transaction([
      this.prisma.sales.findMany({
        where,
        select: {
          id: true,
          customerId: true,
          branchId: true,
          invoiceNumber: true,
          status: true,
          totalAmount: true,
          subTotal: true,
          createdAt: true,
          updatedAt: true,
          customer: {
            select: {
              id: true,
              name: true,
              phone: true,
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
                },
              },
            },
          },
        },
        skip,
        take: data.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.sales.count({
        where,
      }),
    ]);

    return {
      data: sales,
      meta: {
        total,
        page: data.page,
        limit: data.limit,
        totalPages: Math.ceil(total / data.limit),
      },
    };
  }
  async findSaleReturnById(id: number, tx?: Prisma.TransactionClient) {
    const client = tx ?? this.prisma;

    const saleReturn = await client.salesReturn.findUnique({
      where: { id },
      include: {
        sales: {
          include: {
            customer: {
              select: {
                id: true,
                name: true,
                phone: true,
              },
            },
            branch: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        items: {
          include: {
            salesItem: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                batch: {
                  select: {
                    id: true,
                    batchNumber: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!saleReturn) {
      throw new NotFoundException(`Sales return ${id} not found`);
    }

    return saleReturn;
  }
  async findAllSalesReturn(data: GetSaleReturnDto) {
    const where: Prisma.SalesReturnWhereInput = {};

    if (data.customerId !== undefined || data.branchId !== undefined) {
      where.sales = {
        ...(data.customerId !== undefined && {
          customerId: data.customerId,
        }),
        ...(data.branchId !== undefined && {
          branchId: data.branchId,
        }),
      };
    }
    if (data.salesId !== undefined) {
      where.salesId = data.salesId;
    }
    if (data.returnNumber) {
      where.returnNumber = data.returnNumber;
    }

    if (data.startDate) {
      where.createdAt = {
        gte: new Date(data.startDate),
      };
    }
    const skip = (data.page - 1) * data.limit;
    const [saleReturn, total] = await this.prisma.$transaction([
      this.prisma.salesReturn.findMany({
        where,
        include: {
          sales: {
            include: {
              customer: {
                select: {
                  id: true,
                  name: true,
                  phone: true,
                },
              },
              branch: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
          items: {
            include: {
              salesItem: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                    },
                  },
                  batch: {
                    select: {
                      id: true,
                      batchNumber: true,
                    },
                  },
                },
              },
            },
          },
        },
        skip,
        take: data.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.salesReturn.count({
        where,
      }),
    ]);
    return {
      data: saleReturn,

      meta: {
        total,
        page: data.page,
        limit: data.limit,
        totalPages: Math.ceil(total / data.limit),
      },
    };
  }

  async cancelSale(id: number) {
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const sale = await tx.sales.findUnique({
              where: { id },
              include: {
                items: {
                  include: {
                    returnItems: {
                      select: {
                        quantity: true,
                      },
                    },
                  },
                },
              },
            });

            if (!sale) {
              throw new NotFoundException(`Sale ${id} not found`);
            }

            if (sale.status !== 'COMPLETED') {
              throw new BadRequestException(`Sale ${id} is already cancelled`);
            }

            for (const item of sale.items) {
              const returnedQuantity = item.returnItems.reduce(
                (total, returnItem) => total + returnItem.quantity,
                0,
              );

              const remainingQuantity = item.quantity - returnedQuantity;

              if (remainingQuantity <= 0) {
                continue;
              }

              const inventory = await tx.inventory.findUnique({
                where: {
                  branchId_batchId: {
                    branchId: sale.branchId,
                    batchId: item.batchId,
                  },
                },
              });

              if (!inventory) {
                throw new ConflictException(
                  `Inventory not found for batch ${item.batchId} in branch ${sale.branchId}`,
                );
              }

              const updatedInventory = await tx.inventory.update({
                where: {
                  id: inventory.id,
                },
                data: {
                  quantity: {
                    increment: remainingQuantity,
                  },
                },
              });

              await tx.stockMovement.create({
                data: {
                  inventoryId: inventory.id,
                  type: 'SALE_CANCEL',
                  quantity: remainingQuantity,
                  quantityBefore: inventory.quantity,
                  quantityAfter: updatedInventory.quantity,
                },
              });
            }

            await tx.sales.update({
              where: { id },
              data: {
                status: 'CANCELLED',
              },
            });

            return this.findSaleById(id, tx);
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2034'
        ) {
          if (attempt === maxAttempts) {
            throw new ServiceUnavailableException(
              'Sale cancellation failed due to concurrent operations. Please try again.',
            );
          }

          continue;
        }

        throw error;
      }
    }
  }
}
