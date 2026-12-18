import { Injectable, NotFoundException } from '@nestjs/common';

import { ROLE_NAMES } from '../auth/role-names.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FindNotificationsDto } from './dto/find-notifications.dto.js';
import { NOTIFICATION_TYPES } from './notification-types.js';

export type NotificationDraft = {
  userId: number;
  type: string;
  title: string;
  body: string;
  orderId?: number | null;
  dedupeKey: string;
};

type OrderReference = {
  id: number;
  orderNumber: string;
  userId: number;
};

const ORDER_MANAGEMENT_PERMISSIONS = ['VIEW_ORDERS', 'MANAGE_ORDERS'];

const NOTIFICATION_SELECT = {
  id: true,
  title: true,
  body: true,
  type: true,
  isRead: true,
  orderId: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  buildDedupeKey(...parts: (string | number)[]): string {
    return parts.map((part) => String(part)).join(':');
  }

  async createInTransaction(
    tx: Prisma.TransactionClient,
    draft: NotificationDraft,
  ): Promise<void> {
    await this.createManyInTransaction(tx, [draft]);
  }

  async createManyInTransaction(
    tx: Prisma.TransactionClient,
    drafts: NotificationDraft[],
  ): Promise<void> {
    if (drafts.length === 0) {
      return;
    }

    await tx.notification.createMany({
      data: drafts.map((draft) => ({
        userId: draft.userId,
        type: draft.type,
        title: draft.title,
        body: draft.body,
        orderId: draft.orderId ?? null,
        dedupeKey: draft.dedupeKey,
      })),
      skipDuplicates: true,
    });
  }

  async notifyOrderCreated(
    tx: Prisma.TransactionClient,
    params: {
      orderId: number;
      orderNumber: string;
      customerId: number;
      branchId: number;
      branchName: string;
    },
  ): Promise<void> {
    const staff = await tx.user.findMany({
      where: {
        isActive: true,
        id: { not: params.customerId },
        role: {
          isActive: true,
          permissions: {
            some: {
              permission: {
                code: { in: ORDER_MANAGEMENT_PERMISSIONS },
                isActive: true,
              },
            },
          },
        },
        OR: [
          {
            branches: {
              some: { branchId: params.branchId, endedAt: null },
            },
          },
          { role: { name: ROLE_NAMES.COMPANY_OWNER } },
        ],
      },
      select: {
        id: true,
        branches: {
          where: { branchId: params.branchId, endedAt: null },
          select: { id: true },
        },
      },
    });

    const drafts: NotificationDraft[] = [
      {
        userId: params.customerId,
        orderId: params.orderId,
        type: NOTIFICATION_TYPES.ORDER_CREATED,
        title: 'Order received',
        body: `We received your order ${params.orderNumber} and it is waiting to be prepared.`,
        dedupeKey: this.buildDedupeKey(
          'order',
          params.orderId,
          'created',
          'customer',
        ),
      },
      ...staff.map((member) => ({
        userId: member.id,
        orderId: params.orderId,
        type: NOTIFICATION_TYPES.ORDER_CREATED,
        title: 'New order',
        body:
          member.branches.length > 0
            ? `Order ${params.orderNumber} was placed at your branch.`
            : `Order ${params.orderNumber} was placed at ${params.branchName}.`,
        dedupeKey: this.buildDedupeKey(
          'order',
          params.orderId,
          'created',
          'staff',
          member.id,
        ),
      })),
    ];

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyOrderPreparing(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.ORDER_PREPARING,
      title: 'Order in preparation',
      body: `Order ${order.orderNumber} is being prepared.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'preparing'),
    });
  }

  async notifyOrderReady(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.ORDER_READY,
      title: 'Order ready',
      body: `Order ${order.orderNumber} is ready and waiting for a delivery driver.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'ready'),
    });
  }

  async notifyDriverAssigned(
    tx: Prisma.TransactionClient,
    params: {
      orderId: number;
      orderNumber: string;
      driverId: number;
      tripId: number;
    },
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: params.driverId,
      orderId: params.orderId,
      type: NOTIFICATION_TYPES.DRIVER_ASSIGNED,
      title: 'New delivery assigned',
      body: `Order ${params.orderNumber} is assigned to you in trip ${params.tripId}.`,
      dedupeKey: this.buildDedupeKey(
        'order',
        params.orderId,
        'driver_assigned',
        params.driverId,
        'trip',
        params.tripId,
      ),
    });
  }

  async notifyOrderOutForDelivery(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.ORDER_OUT_FOR_DELIVERY,
      title: 'Order out for delivery',
      body: `Order ${order.orderNumber} is on its way to you.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'out_for_delivery'),
    });
  }

  async notifyOrderDelivered(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.ORDER_DELIVERED,
      title: 'Order delivered',
      body: `Order ${order.orderNumber} was delivered. Thank you for shopping with us.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'delivered'),
    });
  }

  async notifyDeliveryFailed(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.DELIVERY_FAILED,
      title: 'Delivery could not be completed',
      body: `We could not deliver order ${order.orderNumber}. It is returning to the branch.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'delivery_failed'),
    });
  }

  async notifyReturnReceived(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.RETURN_RECEIVED,
      title: 'Return received',
      body: `Order ${order.orderNumber} has returned to the branch and is awaiting inspection.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'return_received'),
    });
  }

  async notifyOrderCancelled(
    tx: Prisma.TransactionClient,
    order: OrderReference,
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.ORDER_CANCELLED,
      title: 'Order cancelled',
      body: `Order ${order.orderNumber} was cancelled after the returned items were inspected.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'cancelled'),
    });
  }

  async notifyPaymentCollected(
    tx: Prisma.TransactionClient,
    order: OrderReference & { amount: Prisma.Decimal | string | number },
  ): Promise<void> {
    await this.createInTransaction(tx, {
      userId: order.userId,
      orderId: order.id,
      type: NOTIFICATION_TYPES.PAYMENT_COLLECTED,
      title: 'Payment collected',
      body: `We collected ${order.amount.toString()} for order ${order.orderNumber}.`,
      dedupeKey: this.buildDedupeKey('order', order.id, 'payment_collected'),
    });
  }

  async findMine(userId: number, dto: FindNotificationsDto) {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(dto.unreadOnly ? { isRead: false } : {}),
    };

    const [notifications, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (dto.page - 1) * dto.limit,
        take: dto.limit,
        select: NOTIFICATION_SELECT,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, isRead: false } }),
    ]);

    return {
      data: notifications,
      meta: {
        page: dto.page,
        limit: dto.limit,
        total,
        totalPages: Math.ceil(total / dto.limit),
        unreadCount,
      },
    };
  }

  async unreadCount(userId: number) {
    const count = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });

    return { count };
  }

  async markRead(userId: number, notificationId: number) {
    const result = await this.prisma.notification.updateMany({
      where: { id: notificationId, userId },
      data: { isRead: true },
    });

    if (result.count === 0) {
      throw new NotFoundException('Notification not found');
    }

    return { id: notificationId, isRead: true };
  }

  async markAllRead(userId: number) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });

    return { updated: result.count };
  }
}
