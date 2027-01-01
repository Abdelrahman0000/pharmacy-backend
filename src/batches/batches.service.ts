import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';

type Actor = {
  id: number;
  role: string;
  branchIds: number[];
};

@Injectable()
export class BatchesService {
  constructor(private readonly prisma: PrismaService) {}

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

  private assertCanView(actor: Actor) {
    const allowedRoles = [
      'EMPLOYEE',
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException('You are not allowed to view batches');
    }
  }

  private assertCanManage(actor: Actor) {
    const allowedRoles = ['MULTI_BRANCH_MANAGER', 'COMPANY_OWNER'];

    if (!allowedRoles.includes(actor.role)) {
      throw new ForbiddenException('You are not allowed to manage batches');
    }
  }

  private getBatchScope(actor: Actor): Prisma.BatchWhereInput {
    if (actor.role === 'COMPANY_OWNER') {
      return {};
    }

    return {
      inventory: {
        some: {
          branchId: {
            in: actor.branchIds,
          },
          branch: {
            isActive: true,
          },
        },
      },
    };
  }

  async findAll(userId: number) {
    const actor = await this.getActor(userId);

    this.assertCanView(actor);

    const batches = await this.prisma.batch.findMany({
      where: this.getBatchScope(actor),
      include: {
        product: true,
        inventory: {
          where: actor.role === 'COMPANY_OWNER'
            ? { branch: { isActive: true } }
            : { branchId: { in: actor.branchIds }, branch: { isActive: true } },
          include: {
            branch: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: {
        id: 'asc',
      },
    });

    return batches.map((batch) => ({
      ...batch,
      inventory: batch.inventory.map((item) => ({
        ...item,
        availableQuantity: Math.max(0, item.quantity - item.reservedQuantity),
      })),
    }));
  }

  async findOne(id: number, userId: number) {
    const actor = await this.getActor(userId);

    this.assertCanView(actor);

    const result = await this.prisma.batch.findFirst({
      where: {
        id,
        ...this.getBatchScope(actor),
      },
      include: {
        product: true,
      },
    });

    if (!result) {
      throw new NotFoundException('Batch not found');
    }

    return result;
  }

  async update(id: number, updateBatchDto: UpdateBatchDto, userId: number) {
    const actor = await this.getActor(userId);

    this.assertCanManage(actor);

    if (Object.keys(updateBatchDto).length === 0) {
      throw new BadRequestException(
        'At least one field must be provided for update',
      );
    }

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const batch = await tx.batch.findFirst({
            where: {
              id,
              ...this.getBatchScope(actor),
            },
          });

          if (!batch) {
            throw new NotFoundException('Batch not found');
          }

          const hasHistory = await tx.batch.findFirst({
            where: {
              id,
              OR: [
                {
                  purchaseItems: {
                    some: {},
                  },
                },
                {
                  salesItems: {
                    some: {},
                  },
                },
                {
                  inventory: {
                    some: {
                      stockMovements: {
                        some: {},
                      },
                    },
                  },
                },
                {
                  stockRequests: {
                    some: {},
                  },
                },
              ],
            },
            select: {
              id: true,
            },
          });

          if (hasHistory) {
            throw new ConflictException(
              'This batch cannot be updated because it has historical records',
            );
          }

          return tx.batch.update({
            where: {
              id,
            },
            data: {
              ...(updateBatchDto.batchNumber !== undefined && {
                batchNumber: updateBatchDto.batchNumber,
              }),
              ...(updateBatchDto.expiryDate !== undefined && {
                expiryDate: this.egyptDateToUTC(updateBatchDto.expiryDate),
              }),
            },
            include: {
              product: true,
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
        throw new ConflictException(
          'This batch number already exists for this product',
        );
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'Batch update conflicted with another operation. Please try again',
        );
      }

      throw error;
    }
  }

  async createTransactionBatch(
    tx: Prisma.TransactionClient,
    createBatchDto: {
      productId: number;
      batchNumber: string;
      expiryDate: string;
    },
  ) {
    const product = await tx.product.findFirst({
      where: {
        id: createBatchDto.productId,
        isActive: true,
      },
    });

    if (!product) {
      throw new NotFoundException('The product is not found or not active');
    }

    const existingBatch = await tx.batch.findUnique({
      where: {
        productId_batchNumber: {
          productId: createBatchDto.productId,
          batchNumber: createBatchDto.batchNumber,
        },
      },
    });

    if (existingBatch) {
      const existingExpiry = formatInTimeZone(
        existingBatch.expiryDate,
        'Africa/Cairo',
        'yyyy-MM-dd',
      );

      if (existingExpiry !== createBatchDto.expiryDate) {
        throw new ConflictException(
          'This batch number already exists with a different expiry date',
        );
      }

      return existingBatch;
    }

    try {
      return await tx.batch.create({
        data: {
          ...createBatchDto,
          expiryDate: this.egyptDateToUTC(createBatchDto.expiryDate),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('This batch already exists');
      }

      throw error;
    }
  }
}
