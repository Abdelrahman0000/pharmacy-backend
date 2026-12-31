import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import {
  isWriteConflictError,
  waitBeforeRetry,
  WRITE_CONFLICT_ATTEMPTS,
} from '../prisma/write-conflict.js';

import { CreatePurchaseItemDto } from './dto/create-purchase-item.dto.js';
import { CreatePurchaseDto } from './dto/create-purchase.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { fromZonedTime, toZonedTime, formatInTimeZone } from 'date-fns-tz';
import { GetPurchasesDto } from './dto/get-purchases.dto.js';
import { UpdatePurchaseDto } from './dto/update-purchase.dto.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { BatchesService } from '../batches/batches.service.js';

type Actor = {
  id: number;
  role: string;
  branchIds: number[];
};

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly batchesService: BatchesService,
  ) {}

  private egyptDateToUTC(date: string) {
    return fromZonedTime(`${date}T00:00:00`, 'Africa/Cairo');
  }

  private async getActor(userId: number): Promise<Actor> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        role: {
          select: {
            name: true,
            isActive: true,
          },
        },
        branches: {
          where: {
            endedAt: null,
            branch: {
              isActive: true,
            },
          },
          select: {
            branchId: true,
          },
        },
      },
    });

    if (!user || !user.isActive || !user.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    return {
      id: user.id,
      role: user.role.name,
      branchIds: user.branches.map((branch) => branch.branchId),
    };
  }

  private assertCanAccessPurchases(actor: Actor) {
    const allowedRoles = [
      'EMPLOYEE',
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException('You are not allowed to access purchases');
    }
  }

  private assertBranchAccess(actor: Actor, branchId: number) {
    if (actor.role === 'COMPANY_OWNER') {
      return;
    }

    if (!actor.branchIds.includes(branchId)) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }
  }

  private getBranchScope(actor: Actor): Prisma.PurchaseWhereInput {
    if (actor.role === 'COMPANY_OWNER') {
      return {};
    }

    return {
      branchId: {
        in: actor.branchIds,
      },
    };
  }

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

  async validateSupplier(tx: Prisma.TransactionClient, supplierId: number) {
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

  async validateBranch(tx: Prisma.TransactionClient, branchId: number) {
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

    const existingProductIds = new Set(products.map((product) => product.id));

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

  async createPurchase(userId: number, data: CreatePurchaseDto) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);
    this.assertBranchAccess(actor, data.branchId);

    let attempts = 0;
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await this.validateSupplier(tx, data.supplierId);
            await this.validateBranch(tx, data.branchId);

            this.validateExpiryDates(data.items);

            await this.validateProducts(tx, data.items, data.branchId);

            const countTotalPrice = data.items.reduce(
              (total, item) =>
                total.add(new Prisma.Decimal(item.unitCost).mul(item.quantity)),
              new Prisma.Decimal(0),
            );

            return tx.purchase.create({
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
                    expiryDate: this.egyptDateToUTC(item.expiryDate),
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
          isWriteConflictError(error)
        ) {
          attempts++;
          await waitBeforeRetry(attempts);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Purchase transaction failed after maximum retry attempts',
    );
  }

  async findAllPurchases(userId: number, filters: GetPurchasesDto) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);

    if (
      filters.startDate &&
      filters.endDate &&
      new Date(filters.startDate) > new Date(filters.endDate)
    ) {
      throw new BadRequestException('Start date cannot be later than end date');
    }

    const where: Prisma.PurchaseWhereInput = {
      ...this.getBranchScope(actor),
    };

    if (filters.supplierId) {
      where.supplierId = filters.supplierId;
    }

    if (filters.branchId !== undefined) {
      this.assertBranchAccess(actor, filters.branchId);
      where.branchId = filters.branchId;
    }

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.invoiceNumber) {
      where.invoiceNumber = filters.invoiceNumber;
    }

    if (filters.startDate || filters.endDate) {
      where.createdAt = {};

      if (filters.startDate) {
        where.createdAt.gte = this.egyptDateToUTC(filters.startDate);
      }

      if (filters.endDate) {
        const nextDay = new Date(`${filters.endDate}T00:00:00Z`);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);

        where.createdAt.lt = this.egyptDateToUTC(
          nextDay.toISOString().slice(0, 10),
        );
      }
    }

    const skip = (filters.page - 1) * filters.limit;

    const [purchases, total] = await this.prisma.$transaction([
      this.prisma.purchase.findMany({
        where,
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          totalAmount: true,
          createdAt: true,
          supplier: {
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
              address: true,
            },
          },
          items: {
            select: {
              id: true,
              batchNumber: true,
              quantity: true,
              unitCost: true,
              expiryDate: true,
              product: {
                select: {
                  id: true,
                  name: true,
                  barcode: true,
                },
              },
              batch: {
                select: {
                  id: true,
                  batchNumber: true,
                  expiryDate: true,
                },
              },
            },
          },
        },
        skip,
        take: filters.limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.purchase.count({ where }),
    ]);

    return {
      data: purchases,
      meta: {
        total,
        page: filters.page,
        limit: filters.limit,
        totalPages: Math.ceil(total / filters.limit),
      },
    };
  }

  async findPurchaseById(userId: number, id: number) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);

    const purchase = await this.prisma.purchase.findFirst({
      where: {
        id,
        ...this.getBranchScope(actor),
      },
      select: {
        id: true,
        invoiceNumber: true,
        status: true,
        totalAmount: true,
        createdAt: true,
        supplier: {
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
            address: true,
          },
        },
        items: {
          select: {
            id: true,
            batchNumber: true,
            quantity: true,
            unitCost: true,
            expiryDate: true,
            product: {
              select: {
                id: true,
                name: true,
                barcode: true,
              },
            },
            batch: {
              select: {
                id: true,
                batchNumber: true,
                expiryDate: true,
              },
            },
          },
        },
      },
    });

    if (!purchase) {
      throw new NotFoundException(`Purchase with ID ${id} not found`);
    }

    return purchase;
  }

  async updatePurchase(userId: number, id: number, data: UpdatePurchaseDto) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);

    this.assertBranchAccess(
      actor,
      data.branchId ??
        (
          await this.prisma.purchase.findUnique({
            where: { id },
            select: { branchId: true },
          })
        )?.branchId ??
        0,
    );

    if (
      data.supplierId === undefined &&
      data.branchId === undefined &&
      data.invoiceNumber === undefined &&
      data.items === undefined
    ) {
      throw new BadRequestException(
        'At least one field must be provided for update',
      );
    }

    if (data.items !== undefined && data.items.length === 0) {
      throw new BadRequestException('Purchase must contain at least one item');
    }

    let attempts = 0;
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const currentPurchase = await tx.purchase.findUnique({
              where: { id },
            });

            if (!currentPurchase) {
              throw new NotFoundException(`Purchase with ID ${id} not found`);
            }

            this.assertBranchAccess(actor, currentPurchase.branchId);

            if (currentPurchase.status !== 'DRAFT') {
              throw new ConflictException(
                `Purchase with ID ${id} cannot be updated because its status is not DRAFT`,
              );
            }

            const finalSupplierId =
              data.supplierId ?? currentPurchase.supplierId;

            const finalBranchId = data.branchId ?? currentPurchase.branchId;

            this.assertBranchAccess(actor, finalBranchId);

            if (data.supplierId !== undefined) {
              await this.validateSupplier(tx, finalSupplierId);
            }

            if (data.branchId !== undefined) {
              await this.validateBranch(tx, finalBranchId);
            }

            const updateData: Prisma.PurchaseUpdateInput = {
              ...(data.supplierId !== undefined && {
                supplier: {
                  connect: { id: finalSupplierId },
                },
              }),
              ...(data.branchId !== undefined && {
                branch: {
                  connect: { id: finalBranchId },
                },
              }),
              ...(data.invoiceNumber !== undefined && {
                invoiceNumber: data.invoiceNumber,
              }),
            };

            if (data.items !== undefined) {
              this.validateExpiryDates(data.items);

              await this.validateProducts(tx, data.items, finalBranchId);

              const countTotalPrice = data.items.reduce(
                (total, item) =>
                  total.add(
                    new Prisma.Decimal(item.unitCost).mul(item.quantity),
                  ),
                new Prisma.Decimal(0),
              );

              updateData.totalAmount = countTotalPrice;

              updateData.items = {
                deleteMany: {},
                create: data.items.map((item) => ({
                  batchNumber: item.batchNumber,
                  quantity: item.quantity,
                  unitCost: item.unitCost,
                  expiryDate: this.egyptDateToUTC(item.expiryDate),
                  product: {
                    connect: { id: item.productId },
                  },
                })),
              };
            }

            return tx.purchase.update({
              where: { id },
              data: updateData,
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

          if (
            Array.isArray(target) &&
            target.includes('supplierId') &&
            target.includes('invoiceNumber')
          ) {
            throw new ConflictException(
              'Invoice number already exists for this supplier',
            );
          }

          throw new ConflictException(
            'A record with the same unique value already exists',
          );
        }

        if (
          isWriteConflictError(error)
        ) {
          attempts++;
          await waitBeforeRetry(attempts);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Purchase transaction failed after maximum retry attempts',
    );
  }

  async approvePurchase(userId: number, id: number) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);

    let attempts = 0;
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const purchase = await tx.purchase.findUnique({
              where: { id },
              select: {
                id: true,
                invoiceNumber: true,
                status: true,
                totalAmount: true,
                createdAt: true,
                branchId: true,
                supplier: {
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
                    address: true,
                  },
                },
                items: {
                  select: {
                    id: true,
                    batchNumber: true,
                    quantity: true,
                    unitCost: true,
                    expiryDate: true,
                    product: {
                      select: {
                        id: true,
                        name: true,
                        barcode: true,
                      },
                    },
                    batch: {
                      select: {
                        id: true,
                        batchNumber: true,
                        expiryDate: true,
                      },
                    },
                  },
                },
              },
            });

            if (!purchase) {
              throw new NotFoundException(`Purchase with ID ${id} not found`);
            }

            this.assertBranchAccess(actor, purchase.branchId);

            if (purchase.status !== 'DRAFT') {
              throw new ConflictException(
                `Purchase with ID ${id} cannot be approved because its status is not DRAFT`,
              );
            }

            if (purchase.items.length === 0) {
              throw new BadRequestException(
                'Purchase must contain at least one item to be approved',
              );
            }

            const updatedItems = [];

            for (const item of purchase.items) {
              let batchId = item.batch?.id;

              if (batchId === undefined) {
                const batch = await this.batchesService.createTransactionBatch(
                  tx,
                  {
                    productId: item.product.id,
                    batchNumber: item.batchNumber,
                    expiryDate: formatInTimeZone(
                      item.expiryDate,
                      'Africa/Cairo',
                      'yyyy-MM-dd',
                    ),
                  },
                );

                batchId = batch.id;
              }

              const updatedItem = await tx.purchaseItem.update({
                where: { id: item.id },
                data: { batchId },
              });

              await this.inventoryService.stockInWithTransaction(
                tx,
                {
                  branchId: purchase.branch.id,
                  batchId,
                  quantity: item.quantity,
                },
                actor.id,
              );

              updatedItems.push(updatedItem);
            }

            const updatedPurchase = await tx.purchase.update({
              where: { id },
              data: { status: 'APPROVED' },
            });

            return {
              purchase: updatedPurchase,
              items: updatedItems,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          isWriteConflictError(error)
        ) {
          attempts++;
          await waitBeforeRetry(attempts);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Purchase transaction failed after maximum retry attempts',
    );
  }

  async cancelPurchase(userId: number, id: number) {
    const actor = await this.getActor(userId);

    this.assertCanAccessPurchases(actor);

    let attempts = 0;
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    while (attempts < maxAttempts) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const purchase = await tx.purchase.findUnique({
              where: { id },
              select: {
                id: true,
                status: true,
                branchId: true,
              },
            });

            if (!purchase) {
              throw new NotFoundException(`Purchase with ID ${id} not found`);
            }

            this.assertBranchAccess(actor, purchase.branchId);

            if (purchase.status !== 'DRAFT') {
              throw new ConflictException(
                'Only DRAFT purchases can be cancelled',
              );
            }

            await tx.purchaseItem.deleteMany({
              where: { purchaseId: id },
            });

            await tx.purchase.delete({
              where: { id },
            });

            return {
              message: 'Purchase cancelled and deleted successfully',
              purchaseId: id,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          isWriteConflictError(error)
        ) {
          attempts++;
          await waitBeforeRetry(attempts);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Purchase cancellation failed after maximum retry attempts',
    );
  }
}
