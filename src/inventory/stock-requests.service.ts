import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';

import { PrismaService } from '../prisma/prisma.service.js';
import {
  isWriteConflictError,
  waitBeforeRetry,
  WRITE_CONFLICT_ATTEMPTS,
} from '../prisma/write-conflict.js';

import { Prisma } from '../generated/prisma/client.js';
import { InventoryService } from './inventory.service.js';
import { BatchesService } from '../batches/batches.service.js';

import { CreateStockInRequestDto } from './dto/create-stock-in-request.dto.js';
import { CreateStockOutRequestDto } from './dto/create-stock-out-request.dto.js';
import { FilterStockRequestsDto } from './dto/filter-stock-requests.dto.js';
import { FilterStockMovementsDto } from './dto/filter-stock-movements.dto.js';
import { FilterStockLevelsDto } from './dto/filter-stock-levels.dto.js';

type Actor = {
  id: number;
  role: string;
  branchIds: number[];
};

@Injectable()
export class StockRequestsService {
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
      where: {
        id: userId,
      },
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

  private assertCanCreate(actor: Actor) {
    const allowedRoles = [
      'EMPLOYEE',
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException(
        'You are not allowed to create stock requests',
      );
    }
  }

  private assertCanProcess(actor: Actor) {
    const allowedRoles = [
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException(
        'You are not allowed to process stock requests',
      );
    }
  }

  private assertCanView(actor: Actor) {
    const allowedRoles = [
      'EMPLOYEE',
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException(
        'You are not allowed to view stock requests',
      );
    }
  }

  private assertBranchAccess(actor: Actor, branchId: number) {
    if (actor.role === 'COMPANY_OWNER') {
      return;
    }

    if (!actor.branchIds.includes(branchId)) {
      throw new ForbiddenException(
        'You are not allowed to access this branch',
      );
    }
  }

  private assertCanTransfer(actor: Actor) {
    const allowedRoles = [
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException(
        'Only multi-branch managers and company owners can transfer stock',
      );
    }
  }

  private async validateBranch(
    tx: Prisma.TransactionClient,
    branchId: number,
  ) {
    const branch = await tx.branch.findFirst({
      where: {
        id: branchId,
        isActive: true,
      },
    });

    if (!branch) {
      throw new NotFoundException('Branch not found or inactive');
    }
  }

  private async validateProductInBranch(
    tx: Prisma.TransactionClient,
    branchId: number,
    productId: number,
  ) {
    const product = await tx.product.findFirst({
      where: {
        id: productId,
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException('Product not found or inactive');
    }

    const branchProduct = await tx.branchProduct.findUnique({
      where: {
        branchId_productId: {
          branchId,
          productId,
        },
      },
    });

    if (!branchProduct || !branchProduct.isAvailable) {
      throw new BadRequestException(
        'Product is not available in this branch',
      );
    }
  }

  async createStockInRequest(
    userId: number,
    data: CreateStockInRequestDto,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanCreate(actor);
    this.assertBranchAccess(actor, data.branchId);

    const hasBatchId = data.batchId !== undefined;

    const hasNewBatchDetails =
      data.productId !== undefined &&
      data.batchNumber !== undefined &&
      data.expiryDate !== undefined;

    if (hasBatchId === hasNewBatchDetails) {
      throw new BadRequestException(
        'Provide either batchId or productId, batchNumber and expiryDate',
      );
    }

    if (
      (data.productId !== undefined ||
        data.batchNumber !== undefined ||
        data.expiryDate !== undefined) &&
      !hasNewBatchDetails
    ) {
      throw new BadRequestException(
        'New batch requires productId, batchNumber and expiryDate',
      );
    }

    if (data.expiryDate) {
      const expiryDate = this.egyptDateToUTC(data.expiryDate);

      if (expiryDate <= new Date()) {
        throw new BadRequestException(
          'Batch expiry date must be in the future',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await this.validateBranch(tx, data.branchId);

      if (hasBatchId) {
        await this.inventoryService.checkIfBranchIdAndBatchIdExist(
          tx,
          data.branchId,
          data.batchId!,
        );
      } else {
        await this.validateProductInBranch(
          tx,
          data.branchId,
          data.productId!,
        );
      }

      return tx.stockRequest.create({
        data: {
          branchId: data.branchId,
          type: 'STOCK_IN',
          quantity: data.quantity,
          batchId: data.batchId,
          productId: data.productId,
          batchNumber: data.batchNumber,
          expiryDate: data.expiryDate
            ? this.egyptDateToUTC(data.expiryDate)
            : undefined,
          requestedById: actor.id,
        },
        include: {
          branch: true,
          batch: {
            include: {
              product: true,
            },
          },
          product: true,
          requestedBy: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
    });
  }

  async createStockOutRequest(
    userId: number,
    data: CreateStockOutRequestDto,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanCreate(actor);
    this.assertBranchAccess(actor, data.branchId);

    return this.prisma.$transaction(async (tx) => {
      await this.validateBranch(tx, data.branchId);

      await this.inventoryService.checkIfBranchIdAndBatchIdExist(
        tx,
        data.branchId,
        data.batchId,
      );

      return tx.stockRequest.create({
        data: {
          branchId: data.branchId,
          type: 'STOCK_OUT',
          batchId: data.batchId,
          quantity: data.quantity,
          requestedById: actor.id,
        },
        include: {
          branch: true,
          batch: {
            include: {
              product: true,
            },
          },
          requestedBy: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
    });
  }


  async findStockLevels(userId: number, filters: FilterStockLevelsDto) {
    const actor = await this.getActor(userId);
    this.assertCanView(actor);

    const whereParts: Prisma.Sql[] = [];
    if (actor.role !== 'COMPANY_OWNER') {
      if (actor.branchIds.length === 0) {
        return {
          data: [],
          pagination: {
            total: 0,
            page: filters.page,
            limit: filters.limit,
            totalPages: 0,
          },
        };
      }
      whereParts.push(Prisma.sql`i."branchId" IN (${Prisma.join(actor.branchIds)})`);
    }

    if (filters.branchId !== undefined) {
      this.assertBranchAccess(actor, filters.branchId);
      whereParts.push(Prisma.sql`i."branchId" = ${filters.branchId}`);
    }

    if (filters.productId !== undefined) {
      whereParts.push(Prisma.sql`p.id = ${filters.productId}`);
    }

    if (filters.lowStockOnly === 'true') {
      whereParts.push(
        Prisma.sql`GREATEST(i.quantity - i."reservedQuantity", 0) <= ${filters.lowStockThreshold}`,
      );
    }

    if (filters.expiryWithinDays !== undefined) {
      const now = new Date();
      const cutoff = new Date(now.getTime() + filters.expiryWithinDays * 24 * 60 * 60 * 1000);
      whereParts.push(Prisma.sql`ba."expiryDate" >= ${now} AND ba."expiryDate" <= ${cutoff}`);
    }

    const whereSql = whereParts.length
      ? Prisma.sql`WHERE ${Prisma.join(whereParts, ' AND ')}`
      : Prisma.empty;
    const skip = (filters.page - 1) * filters.limit;

    const [rows, countRows] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: number;
          branchId: number;
          branchName: string;
          batchId: number;
          batchNumber: string;
          expiryDate: Date;
          quantity: number;
          reservedQuantity: number;
          productId: number;
          productName: string;
        }[]
      >(Prisma.sql`
        SELECT
          i.id,
          i."branchId",
          br.name AS "branchName",
          i."batchId",
          ba."batchNumber",
          ba."expiryDate",
          i.quantity,
          i."reservedQuantity",
          p.id AS "productId",
          p.name AS "productName"
        FROM "Inventory" i
        INNER JOIN "Branch" br ON br.id = i."branchId"
        INNER JOIN "Batch" ba ON ba.id = i."batchId"
        INNER JOIN "Product" p ON p.id = ba."productId"
        ${whereSql}
        ORDER BY ba."expiryDate" ASC, p.name ASC, i.id ASC
        LIMIT ${filters.limit}
        OFFSET ${skip}
      `),
      this.prisma.$queryRaw<{ total: bigint }[]>(Prisma.sql`
        SELECT COUNT(*)::bigint AS total
        FROM "Inventory" i
        INNER JOIN "Batch" ba ON ba.id = i."batchId"
        INNER JOIN "Product" p ON p.id = ba."productId"
        ${whereSql}
      `),
    ]);

    const total = Number(countRows[0]?.total ?? 0);
    const now = Date.now();
    const data = rows.map((row) => {
      const availableQuantity = Math.max(
        row.quantity - row.reservedQuantity,
        0,
      );
      const daysToExpiry = Math.ceil(
        (new Date(row.expiryDate).getTime() - now) / (24 * 60 * 60 * 1000),
      );

      return {
        ...row,
        availableQuantity,
        lowStock: availableQuantity <= filters.lowStockThreshold,
        expiryStatus: daysToExpiry < 0 ? 'EXPIRED' : daysToExpiry <= 30 ? 'EXPIRING' : 'VALID',
        daysToExpiry,
      };
    });

    return {
      data,
      pagination: {
        total,
        page: filters.page,
        limit: filters.limit,
        totalPages: Math.ceil(total / filters.limit),
      },
    };
  }

  async findAllRequests(
    userId: number,
    filters: FilterStockRequestsDto,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanView(actor);

    const where: Prisma.StockRequestWhereInput = {};

    if (actor.role !== 'COMPANY_OWNER') {
      where.branchId = {
        in: actor.branchIds,
      };
    }

    if (filters.branchId !== undefined) {
      this.assertBranchAccess(actor, filters.branchId);
      where.branchId = filters.branchId;
    }

    if (filters.status) {
      where.status = filters.status;
    }

    if (filters.type) {
      where.type = filters.type;
    }

    const skip = (filters.page - 1) * filters.limit;

    const [requests, total] = await this.prisma.$transaction([
      this.prisma.stockRequest.findMany({
        where,
        include: {
          branch: true,
          batch: {
            include: {
              product: true,
            },
          },
          product: true,
          requestedBy: {
            select: {
              id: true,
              name: true,
            },
          },
          processedBy: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: [
          {
            createdAt: 'desc',
          },
          {
            id: 'desc',
          },
        ],
        skip,
        take: filters.limit,
      }),
      this.prisma.stockRequest.count({
        where,
      }),
    ]);

    return {
      data: requests,
      pagination: {
        total,
        page: filters.page,
        limit: filters.limit,
        totalPages: Math.ceil(total / filters.limit),
      },
    };
  }

  async approveRequest(userId: number, requestId: number) {
    const actor = await this.getActor(userId);

    this.assertCanProcess(actor);

    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const request = await tx.stockRequest.findUnique({
              where: {
                id: requestId,
              },
            });

            if (!request) {
              throw new NotFoundException('Stock request not found');
            }

            this.assertBranchAccess(actor, request.branchId);

            const claimed = await tx.stockRequest.updateMany({
              where: {
                id: request.id,
                status: 'PENDING',
              },
              data: {
                status: 'APPROVED',
                processedById: actor.id,
                processedAt: new Date(),
                rejectionReason: null,
              },
            });

            if (claimed.count === 0) {
              throw new ConflictException(
                'Only pending requests can be approved',
              );
            }

            let inventoryResult;

            if (request.type === 'STOCK_IN') {
              let batchId = request.batchId;

              if (batchId === null) {
                if (
                  request.productId === null ||
                  request.batchNumber === null ||
                  request.expiryDate === null
                ) {
                  throw new BadRequestException(
                    'Stock-in request is missing batch information',
                  );
                }

                const batch = await this.batchesService.createTransactionBatch(
                  tx,
                  {
                    productId: request.productId,
                    batchNumber: request.batchNumber,
                    expiryDate: formatInTimeZone(
                      request.expiryDate,
                      'Africa/Cairo',
                      'yyyy-MM-dd',
                    ),
                  },
                );

                batchId = batch.id;

                await tx.stockRequest.update({
                  where: {
                    id: request.id,
                  },
                  data: {
                    batchId,
                  },
                });
              }

              inventoryResult =
                await this.inventoryService.stockInWithTransaction(
                  tx,
                  {
                    branchId: request.branchId,
                    batchId,
                    quantity: request.quantity,
                  },
                  actor.id,
                );
            } else {
              if (request.batchId === null) {
                throw new BadRequestException(
                  'Stock-out request has no batch',
                );
              }

              inventoryResult =
                await this.inventoryService.stockOutWithTransaction(
                  tx,
                  {
                    branchId: request.branchId,
                    batchId: request.batchId,
                    quantity: request.quantity,
                  },
                  actor.id,
                );
            }

            const updatedRequest = await tx.stockRequest.findUniqueOrThrow({
              where: {
                id: request.id,
              },
              include: {
                branch: true,
                batch: {
                  include: {
                    product: true,
                  },
                },
                product: true,
                requestedBy: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                processedBy: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            });

            return {
              request: updatedRequest,
              inventory: inventoryResult,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          },
        );
      } catch (error) {
        if (
          isWriteConflictError(error) &&
          attempt < maxAttempts
        ) {
          await waitBeforeRetry(attempt);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Stock request approval failed after maximum retry attempts',
    );
  }

  async rejectRequest(
    userId: number,
    requestId: number,
    reason: string,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanProcess(actor);

    const maxAttempts = WRITE_CONFLICT_ATTEMPTS;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            const request = await tx.stockRequest.findUnique({
              where: {
                id: requestId,
              },
            });

            if (!request) {
              throw new NotFoundException('Stock request not found');
            }

            this.assertBranchAccess(actor, request.branchId);

            const claimed = await tx.stockRequest.updateMany({
              where: {
                id: request.id,
                status: 'PENDING',
              },
              data: {
                status: 'REJECTED',
                processedById: actor.id,
                processedAt: new Date(),
                rejectionReason: reason,
              },
            });

            if (claimed.count === 0) {
              throw new ConflictException(
                'Only pending requests can be rejected',
              );
            }

            return tx.stockRequest.findUniqueOrThrow({
              where: {
                id: request.id,
              },
              include: {
                branch: true,
                batch: {
                  include: {
                    product: true,
                  },
                },
                product: true,
                requestedBy: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                processedBy: {
                  select: {
                    id: true,
                    name: true,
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
          isWriteConflictError(error) &&
          attempt < maxAttempts
        ) {
          await waitBeforeRetry(attempt);

          continue;
        }

        throw error;
      }
    }

    throw new ServiceUnavailableException(
      'Stock request rejection failed after maximum retry attempts',
    );
  }

  async transferStock(
    userId: number,
    sourceBranchId: number,
    destinationBranchId: number,
    batchId: number,
    quantity: number,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanTransfer(actor);
    this.assertBranchAccess(actor, sourceBranchId);
    this.assertBranchAccess(actor, destinationBranchId);

    return this.inventoryService.stockTransfer(
      sourceBranchId,
      destinationBranchId,
      batchId,
      quantity,
      actor.id,
    );
  }

  async findMovements(
    userId: number,
    filters: FilterStockMovementsDto,
  ) {
    const actor = await this.getActor(userId);

    this.assertCanView(actor);

    return this.inventoryService.findMovements(
      filters,
      actor.role === 'COMPANY_OWNER'
        ? undefined
        : actor.branchIds,
    );
  }
}
