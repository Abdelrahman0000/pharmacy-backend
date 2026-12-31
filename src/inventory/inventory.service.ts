import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';

import { fromZonedTime } from 'date-fns-tz';

import { PrismaService } from '../prisma/prisma.service.js';
import {
  isWriteConflictError,
  waitBeforeRetry,
  writeConflictExhausted,
  WRITE_CONFLICT_ATTEMPTS,
} from '../prisma/write-conflict.js';
import { Prisma, StockMovementType } from '../generated/prisma/client.js';

import { StockInDto } from './dto/stock-in.dto.js';
import { StockOutDto } from './dto/stock-out.dto.js';
import { FilterStockMovementsDto } from './dto/filter-stock-movements.dto.js';

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  private egyptDateToUTC(date: string) {
    return fromZonedTime(`${date}T00:00:00`, 'Africa/Cairo');
  }

  private validatePositiveQuantity(quantity: number) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new BadRequestException('Quantity must be a positive safe integer');
    }
  }

  async checkIfBranchIdAndBatchIdExist(
    tx: Prisma.TransactionClient,
    branchId: number,
    batchId: number,
  ) {
    const branch = await tx.branch.findUnique({
      where: { id: branchId },
    });

    if (!branch || !branch.isActive) {
      throw new NotFoundException('Branch not found or inactive');
    }

    const batch = await tx.batch.findUnique({
      where: { id: batchId },
      include: {
        product: true,
      },
    });

    if (!batch) {
      throw new NotFoundException('Batch not found');
    }

    if (!batch.product.isActive) {
      throw new BadRequestException(
        'Cannot process stock for an inactive product',
      );
    }

    const branchProduct = await tx.branchProduct.findUnique({
      where: {
        branchId_productId: {
          branchId,
          productId: batch.productId,
        },
      },
    });

    if (!branchProduct || !branchProduct.isAvailable) {
      throw new BadRequestException('Product is not available in this branch');
    }
  }

  async checkExistingInventoryQuantity(
    tx: Prisma.TransactionClient,
    branchId: number,
    batchId: number,
  ) {
    const inventory = await tx.inventory.findUnique({
      where: {
        branchId_batchId: {
          branchId,
          batchId,
        },
      },
    });

    return inventory?.quantity ?? 0;
  }

  async stockIn(data: StockInDto) {
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => this.stockInWithTransaction(tx, data),
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (isWriteConflictError(error)) {
          if (attempt < maxAttempts) {
            await waitBeforeRetry(attempt);

            continue;
          }

          throw writeConflictExhausted();
        }

        throw error;
      }
    }
  }

  async stockOut(data: StockOutDto) {
    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => this.stockOutWithTransaction(tx, data),
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (isWriteConflictError(error)) {
          if (attempt < maxAttempts) {
            await waitBeforeRetry(attempt);

            continue;
          }

          throw writeConflictExhausted();
        }

        throw error;
      }
    }
  }

  async deductQuantityFromInventory(
    tx: Prisma.TransactionClient,
    batchId: number,
    branchId: number,
    quantity: number,
  ) {
    this.validatePositiveQuantity(quantity);

    const updatedInventory = await tx.$queryRaw<
      {
        id: number;
        branchId: number;
        batchId: number;
        quantity: number;
        reservedQuantity: number;
      }[]
    >`
      UPDATE "Inventory"
      SET "quantity" = "quantity" - ${quantity}
      WHERE "branchId" = ${branchId}
        AND "batchId" = ${batchId}
        AND ("quantity" - "reservedQuantity") >= ${quantity}
      RETURNING
        "id",
        "branchId",
        "batchId",
        "quantity",
        "reservedQuantity";
    `;

    if (updatedInventory.length === 0) {
      const inventory = await tx.inventory.findUnique({
        where: {
          branchId_batchId: {
            branchId,
            batchId,
          },
        },
      });

      if (!inventory) {
        throw new NotFoundException('Inventory record not found');
      }

      throw new BadRequestException('Insufficient available stock');
    }

    const inventory = updatedInventory[0];

    return {
      inventory,
      quantityBefore: inventory.quantity + quantity,
      quantityAfter: inventory.quantity,
    };
  }

  async addQuantityToInventory(
    tx: Prisma.TransactionClient,
    batchId: number,
    branchId: number,
    quantity: number,
  ) {
    this.validatePositiveQuantity(quantity);

    const [incremented] = await tx.$queryRaw<{ id: number }[]>`
      INSERT INTO "Inventory" ("branchId", "batchId", "quantity")
      VALUES (${branchId}, ${batchId}, ${quantity})
      ON CONFLICT ("branchId", "batchId")
      DO UPDATE SET "quantity" = "Inventory"."quantity" + EXCLUDED."quantity"
      RETURNING "id";
    `;

    return tx.inventory.findUniqueOrThrow({
      where: { id: incremented.id },
    });
  }

  async stockTransfer(
    sourceBranchId: number,
    destinationBranchId: number,
    batchId: number,
    quantity: number,
    createdById?: number,
  ) {
    this.validatePositiveQuantity(quantity);

    if (sourceBranchId === destinationBranchId) {
      throw new BadRequestException(
        'Source and destination branches must be different',
      );
    }

    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await this.checkIfBranchIdAndBatchIdExist(
              tx,
              sourceBranchId,
              batchId,
            );

            await this.checkIfBranchIdAndBatchIdExist(
              tx,
              destinationBranchId,
              batchId,
            );

            const deductFromInventory = await this.deductQuantityFromInventory(
              tx,
              batchId,
              sourceBranchId,
              quantity,
            );

            const addToInventory = await this.addQuantityToInventory(
              tx,
              batchId,
              destinationBranchId,
              quantity,
            );

            const movementDeductTransaction = await tx.stockMovement.create({
              data: {
                inventoryId: deductFromInventory.inventory.id,
                type: StockMovementType.TRANSFER_OUT,
                quantity,
                quantityBefore: deductFromInventory.quantityBefore,
                quantityAfter: deductFromInventory.quantityAfter,
                ...(createdById !== undefined ? { createdById } : {}),
              },
            });

            const movementAddTransaction = await tx.stockMovement.create({
              data: {
                inventoryId: addToInventory.id,
                type: StockMovementType.TRANSFER_IN,
                quantity,
                quantityBefore: addToInventory.quantity - quantity,
                quantityAfter: addToInventory.quantity,
                ...(createdById !== undefined ? { createdById } : {}),
              },
            });

            return {
              deductFromInventory,
              addToInventory,
              movementDeductTransaction,
              movementAddTransaction,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (isWriteConflictError(error)) {
          if (attempt < maxAttempts) {
            await waitBeforeRetry(attempt);

            continue;
          }

          throw writeConflictExhausted();
        }

        throw error;
      }
    }
  }

  async findMovements(
    filters: FilterStockMovementsDto,
    allowedBranchIds?: number[],
  ) {
    if (
      filters.startDate &&
      filters.endDate &&
      filters.startDate > filters.endDate
    ) {
      throw new BadRequestException('Start date cannot be after end date');
    }

    const where: Prisma.StockMovementWhereInput = {};
    const inventoryWhere: Prisma.InventoryWhereInput = {};

    if (filters.branchId !== undefined) {
      if (
        allowedBranchIds !== undefined &&
        !allowedBranchIds.includes(filters.branchId)
      ) {
        throw new ForbiddenException(
          'You are not allowed to view movements for this branch',
        );
      }

      inventoryWhere.branchId = filters.branchId;
    } else if (allowedBranchIds !== undefined) {
      inventoryWhere.branchId = {
        in: allowedBranchIds,
      };
    }

    if (filters.batchId !== undefined) {
      inventoryWhere.batchId = filters.batchId;
    }

    if (
      filters.branchId !== undefined ||
      filters.batchId !== undefined ||
      allowedBranchIds !== undefined
    ) {
      where.inventory = {
        is: inventoryWhere,
      };
    }

    if (filters.type) {
      where.type = filters.type;
    }

    if (filters.startDate || filters.endDate) {
      where.createdAt = {};

      if (filters.startDate) {
        where.createdAt.gte = this.egyptDateToUTC(filters.startDate);
      }

      if (filters.endDate) {
        const nextDay = new Date(`${filters.endDate}T00:00:00Z`);

        nextDay.setUTCDate(nextDay.getUTCDate() + 1);

        const nextDayString = nextDay.toISOString().slice(0, 10);

        where.createdAt.lt = this.egyptDateToUTC(nextDayString);
      }
    }

    const skip = (filters.page - 1) * filters.limit;

    const [movements, total] = await this.prisma.$transaction([
      this.prisma.stockMovement.findMany({
        where,
        include: {
          createdBy: {
            select: {
              id: true,
              name: true,
            },
          },
          inventory: {
            include: {
              branch: true,
              batch: {
                include: {
                  product: true,
                },
              },
            },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip,
        take: filters.limit,
      }),

      this.prisma.stockMovement.count({
        where,
      }),
    ]);

    return {
      data: movements,
      pagination: {
        total,
        page: filters.page,
        limit: filters.limit,
        totalPages: Math.ceil(total / filters.limit),
      },
    };
  }

  async stockInWithTransaction(
    tx: Prisma.TransactionClient,
    data: StockInDto,
    createdById?: number,
  ) {
    const { branchId, batchId, quantity } = data;

    this.validatePositiveQuantity(quantity);

    await this.checkIfBranchIdAndBatchIdExist(tx, branchId, batchId);

    const [incremented] = await tx.$queryRaw<
      { id: number; quantity: number }[]
    >`
      INSERT INTO "Inventory" ("branchId", "batchId", "quantity")
      VALUES (${branchId}, ${batchId}, ${quantity})
      ON CONFLICT ("branchId", "batchId")
      DO UPDATE SET "quantity" = "Inventory"."quantity" + EXCLUDED."quantity"
      RETURNING "id", "quantity";
    `;

    const inventory = await tx.inventory.findUniqueOrThrow({
      where: { id: incremented.id },
    });

    const movement = await tx.stockMovement.create({
      data: {
        inventoryId: inventory.id,
        type: StockMovementType.STOCK_IN,
        quantityBefore: incremented.quantity - quantity,
        quantityAfter: incremented.quantity,
        quantity,
        ...(createdById !== undefined ? { createdById } : {}),
      },
    });

    return {
      inventory,
      movement,
    };
  }

  async stockOutWithTransaction(
    tx: Prisma.TransactionClient,
    data: StockOutDto,
    createdById?: number,
  ) {
    const { branchId, batchId, quantity } = data;

    await this.checkIfBranchIdAndBatchIdExist(tx, branchId, batchId);

    const deduction = await this.deductQuantityFromInventory(
      tx,
      batchId,
      branchId,
      quantity,
    );

    const movement = await tx.stockMovement.create({
      data: {
        inventoryId: deduction.inventory.id,
        type: StockMovementType.STOCK_OUT,
        quantity,
        quantityBefore: deduction.quantityBefore,
        quantityAfter: deduction.quantityAfter,
        ...(createdById !== undefined ? { createdById } : {}),
      },
    });

    return {
      updatedInventory: deduction.inventory,
      movement,
    };
  }
}
