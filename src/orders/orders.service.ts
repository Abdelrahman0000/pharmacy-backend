import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service.js';
import {
  isWriteConflictError,
  waitBeforeRetry,
  writeConflictExhausted,
  WRITE_CONFLICT_ATTEMPTS,
} from '../prisma/write-conflict.js';

import {
  AllocationStatus,
  DeliveryStatus,
  OrderCancellationReason,
  OrderEventType,
  OrderStatus,
  Prisma,
} from '../generated/prisma/client.js';
import { FindOrdersDto } from './dto/find-orders.dto.js';
import { FindMyOrdersDto } from './dto/find-my-orders.dto.js';
import { NotificationsService } from '../notifications/notifications.service.js';

type Actor = {
  id: number;
  role: string;
  branchIds: number[];
};

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  private async getActor(
    userId: number,
    tx?: Prisma.TransactionClient,
  ): Promise<Actor> {
    const db = tx ?? this.prisma;
    const user = await db.user.findUnique({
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

    const allowedRoles = [
      'EMPLOYEE',
      'BRANCH_MANAGER',
      'MULTI_BRANCH_MANAGER',
      'COMPANY_OWNER',
    ];

    if (!allowedRoles.includes(user.role.name)) {
      throw new ForbiddenException('You are not allowed to manage orders');
    }

    return {
      id: user.id,
      role: user.role.name,
      branchIds: user.branches.map((branch) => branch.branchId),
    };
  }

  private assertBranchAccess(actor: Actor, branchId: number) {
    if (actor.role === 'COMPANY_OWNER') {
      return;
    }

    if (!actor.branchIds.includes(branchId)) {
      throw new ForbiddenException('You are not allowed to access this branch');
    }
  }

  private getBranchScope(actor: Actor): Prisma.OrderWhereInput {
    if (actor.role === 'COMPANY_OWNER') {
      return {};
    }

    return {
      branchId: {
        in: actor.branchIds,
      },
    };
  }

  private async runTransaction<T>(
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; attempt <= WRITE_CONFLICT_ATTEMPTS; attempt++) {
      try {
        return await this.prisma.$transaction(callback, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (isWriteConflictError(error)) {
          if (attempt < WRITE_CONFLICT_ATTEMPTS) {
            await waitBeforeRetry(attempt);

            continue;
          }

          throw writeConflictExhausted();
        }

        throw error;
      }
    }

    throw new ConflictException('Transaction failed. Please try again.');
  }

  async findAll(userId: number, dto: FindOrdersDto) {
    const actor = await this.getActor(userId);

    const where: Prisma.OrderWhereInput = {
      ...this.getBranchScope(actor),
      ...(dto.status && { status: dto.status }),
    };

    if (dto.branchId !== undefined) {
      this.assertBranchAccess(actor, dto.branchId);
      where.branchId = dto.branchId;
    }

    const skip = (dto.page - 1) * dto.limit;

    const [orders, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          service: true,
          paymentStatus: true,
          subtotal: true,
          deliveryFee: true,
          totalAmount: true,
          recipientName: true,
          recipientPhone: true,
          placedAt: true,
          prepareByAt: true,
          branch: {
            select: {
              id: true,
              name: true,
            },
          },
          user: {
            select: {
              id: true,
              name: true,
              phone: true,
            },
          },
          _count: {
            select: {
              items: true,
            },
          },
        },
        skip,
        take: dto.limit,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
      }),

      this.prisma.order.count({ where }),
    ]);

    return {
      data: orders,
      meta: {
        total,
        page: dto.page,
        limit: dto.limit,
        totalPages: Math.ceil(total / dto.limit),
      },
    };
  }

  async findMine(userId: number, dto: FindMyOrdersDto) {
    const where: Prisma.OrderWhereInput = {
      userId,
      ...(dto.status && { status: dto.status }),
    };

    const skip = (dto.page - 1) * dto.limit;

    const [orders, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        select: {
          id: true,
          orderNumber: true,
          status: true,
          service: true,
          paymentStatus: true,
          subtotal: true,
          deliveryFee: true,
          totalAmount: true,
          recipientName: true,
          recipientPhone: true,
          addressSnapshot: true,
          estimatedMinMinutes: true,
          estimatedMaxMinutes: true,
          customerNotes: true,
          placedAt: true,
          prepareByAt: true,
          branch: {
            select: {
              id: true,
              name: true,
            },
          },
          _count: {
            select: {
              items: true,
            },
          },
        },
        skip,
        take: dto.limit,
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
      }),

      this.prisma.order.count({ where }),
    ]);

    return {
      data: orders,
      meta: {
        total,
        page: dto.page,
        limit: dto.limit,
        totalPages: Math.ceil(total / dto.limit),
      },
    };
  }

  async findMineById(userId: number, orderId: number) {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        userId,
      },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
            address: true,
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
        delivery: {
          select: {
            id: true,
            status: true,
            pickedUpAt: true,
            completedAt: true,
            confirmedAt: true,
            cashCollectedAmount: true,
            cashCollectedAt: true,
            failureReason: true,
            failedAt: true,
            returnedAt: true,
          },
        },
        events: {
          select: {
            id: true,
            type: true,
            createdAt: true,
            reason: true,
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  async findOne(userId: number, orderId: number) {
    const actor = await this.getActor(userId);

    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        ...this.getBranchScope(actor),
      },
      include: {
        branch: {
          select: {
            id: true,
            name: true,
          },
        },
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        preparedBy: {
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
            allocations: {
              include: {
                inventory: {
                  include: {
                    batch: true,
                  },
                },
              },
            },
          },
        },
        delivery: {
          select: {
            id: true,
            status: true,
            pickedUpAt: true,
            completedAt: true,
            confirmedAt: true,
            confirmationMethod: true,
            cashCollectedAmount: true,
            cashCollectedAt: true,
            failureReason: true,
            failureNotes: true,
            failedAt: true,
            returnedAt: true,
            trip: {
              include: {
                driver: {
                  select: {
                    id: true,
                    name: true,
                    phone: true,
                  },
                },
              },
            },
          },
        },
        events: {
          include: {
            actor: {
              select: {
                id: true,
                name: true,
              },
            },
          },
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  private async cancelOrderInTransaction(
    tx: Prisma.TransactionClient,
    order: Prisma.OrderGetPayload<{
      include: {
        items: {
          include: {
            allocations: true;
          };
        };
        delivery: true;
      };
    }>,
    actorId: number,
    cancellationReason: OrderCancellationReason,
    reason: string,
  ) {
    const allocations = order.items.flatMap((item) => item.allocations);

    if (
      allocations.length === 0 ||
      order.items.some((item) => item.allocations.length === 0) ||
      allocations.some(
        (allocation) => allocation.status !== AllocationStatus.RESERVED,
      )
    ) {
      throw new ConflictException(
        'Order reservations are not available for cancellation',
      );
    }

    if (
      order.delivery &&
      (order.delivery.status !== DeliveryStatus.WAITING_DRIVER ||
        order.delivery.tripId !== null)
    ) {
      throw new ConflictException(
        'Assigned or active deliveries cannot be cancelled directly',
      );
    }

    const now = new Date();
    const changed = await tx.order.updateMany({
      where: {
        id: order.id,
        status: order.status,
      },
      data: {
        status: OrderStatus.CANCELLED,
        cancellationReason,
        cancelledAt: now,
      },
    });

    if (changed.count !== 1) {
      throw new ConflictException('Order status has changed');
    }

    const inventoryIds = [
      ...new Set(allocations.map((allocation) => allocation.inventoryId)),
    ].sort((a, b) => a - b);

    for (const inventoryId of inventoryIds) {
      const lockedInventory = await tx.$queryRaw<
        Array<{ id: number; branchId: number }>
      >(
        Prisma.sql`SELECT "id", "branchId" FROM "Inventory" WHERE "id" = ${inventoryId} FOR UPDATE`,
      );

      if (
        lockedInventory.length !== 1 ||
        lockedInventory[0].branchId !== order.branchId
      ) {
        throw new ConflictException(
          'Inventory record is unavailable for this order branch',
        );
      }
    }

    for (const allocation of allocations) {
      const released = await tx.orderItemAllocation.updateMany({
        where: {
          id: allocation.id,
          status: AllocationStatus.RESERVED,
        },
        data: {
          status: AllocationStatus.RELEASED,
          releasedAt: now,
        },
      });

      if (released.count !== 1) {
        throw new ConflictException('Order allocation has already changed');
      }
    }

    for (const inventoryId of inventoryIds) {
      const remainingReservations =
        await tx.orderItemAllocation.aggregate({
          where: {
            inventoryId,
            status: AllocationStatus.RESERVED,
          },
          _sum: {
            quantity: true,
          },
        });

      const inventory = await tx.inventory.updateMany({
        where: {
          id: inventoryId,
          branchId: order.branchId,
        },
        data: {
          reservedQuantity: remainingReservations._sum.quantity ?? 0,
        },
      });

      if (inventory.count !== 1) {
        throw new ConflictException(
          'Inventory record could not be reconciled after releasing reservations',
        );
      }
    }

    if (order.delivery) {
      const cancelledDelivery = await tx.delivery.updateMany({
        where: {
          id: order.delivery.id,
          status: DeliveryStatus.WAITING_DRIVER,
          tripId: null,
        },
        data: {
          status: DeliveryStatus.CANCELLED,
        },
      });

      if (cancelledDelivery.count !== 1) {
        throw new ConflictException('Delivery status has changed');
      }
    }

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        actorId,
        type: OrderEventType.STATUS_CHANGED,
        fromValue: order.status,
        toValue: OrderStatus.CANCELLED,
        reason,
      },
    });

    await this.notificationsService.notifyOrderCancelled(tx, {
      id: order.id,
      orderNumber: order.orderNumber,
      userId: order.userId,
    });

    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
    });
  }

  async cancelMine(userId: number, orderId: number) {
    return this.runTransaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          userId,
        },
        include: {
          items: {
            include: {
              allocations: true,
            },
          },
          delivery: true,
        },
      });

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      if (order.status !== OrderStatus.PENDING) {
        throw new ConflictException(
          'Customers can only cancel PENDING orders',
        );
      }

      return this.cancelOrderInTransaction(
        tx,
        order,
        userId,
        OrderCancellationReason.CUSTOMER_REQUEST,
        'Cancelled by customer',
      );
    });
  }

  async cancelByStaff(userId: number, orderId: number, reason: string) {
    const normalizedReason = reason.trim();

    if (normalizedReason.length < 3 || normalizedReason.length > 500) {
      throw new BadRequestException(
        'Cancellation reason must be between 3 and 500 characters',
      );
    }

    return this.runTransaction(async (tx) => {
      const actor = await this.getActor(userId, tx);
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          ...this.getBranchScope(actor),
        },
        include: {
          items: {
            include: {
              allocations: true,
            },
          },
          delivery: true,
        },
      });

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      if (
        order.status !== OrderStatus.PENDING &&
        order.status !== OrderStatus.PREPARING &&
        order.status !== OrderStatus.READY_FOR_DELIVERY
      ) {
        throw new ConflictException(
          'Staff can only cancel PENDING, PREPARING, or unassigned READY_FOR_DELIVERY orders',
        );
      }

      return this.cancelOrderInTransaction(
        tx,
        order,
        actor.id,
        OrderCancellationReason.OTHER,
        normalizedReason,
      );
    });
  }

  async startPreparation(userId: number, orderId: number) {
    const actor = await this.getActor(userId);

    return this.runTransaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          ...this.getBranchScope(actor),
        },
      });

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      if (order.status !== OrderStatus.PENDING) {
        throw new ConflictException(
          'Only PENDING orders can start preparation',
        );
      }

      const now = new Date();

      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.PREPARING,
          preparingAt: now,
          preparedById: actor.id,
        },
      });

      await tx.orderEvent.create({
        data: {
          orderId,
          actorId: actor.id,
          type: OrderEventType.STATUS_CHANGED,
          fromValue: OrderStatus.PENDING,
          toValue: OrderStatus.PREPARING,
          reason: 'Order preparation started',
        },
      });

      await this.notificationsService.notifyOrderPreparing(tx, updatedOrder);

      return updatedOrder;
    });
  }

  async markReady(userId: number, orderId: number) {
    const actor = await this.getActor(userId);

    return this.runTransaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          ...this.getBranchScope(actor),
        },
        include: {
          delivery: true,
        },
      });

      if (!order) {
        throw new NotFoundException('Order not found');
      }

      if (order.status !== OrderStatus.PREPARING) {
        throw new ConflictException(
          'Only PREPARING orders can be marked as ready',
        );
      }

      if (order.delivery) {
        throw new ConflictException(
          'Delivery record already exists for this order',
        );
      }

      const now = new Date();

      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: {
          status: OrderStatus.READY_FOR_DELIVERY,
          readyAt: now,
        },
      });

      await tx.delivery.create({
        data: {
          orderId,
          status: DeliveryStatus.WAITING_DRIVER,
        },
      });

      await tx.orderEvent.create({
        data: {
          orderId,
          actorId: actor.id,
          type: OrderEventType.STATUS_CHANGED,
          fromValue: OrderStatus.PREPARING,
          toValue: OrderStatus.READY_FOR_DELIVERY,
          reason: 'Order preparation completed',
        },
      });

      await this.notificationsService.notifyOrderReady(tx, updatedOrder);

      return updatedOrder;
    });
  }
}
