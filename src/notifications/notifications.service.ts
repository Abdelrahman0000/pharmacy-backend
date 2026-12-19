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

  private async managementRecipients(
    tx: Prisma.TransactionClient,
    branchIds: number[],
    excludedUserIds: number[],
  ): Promise<{ id: number }[]> {
    return tx.user.findMany({
      where: {
        isActive: true,
        id: { notIn: excludedUserIds },
        role: {
          isActive: true,
          name: {
            in: [
              ROLE_NAMES.COMPANY_OWNER,
              ROLE_NAMES.MULTI_BRANCH_MANAGER,
              ROLE_NAMES.BRANCH_MANAGER,
            ],
          },
        },
        OR: [
          { role: { name: ROLE_NAMES.COMPANY_OWNER } },
          {
            branches: {
              some: {
                branchId: { in: branchIds },
                endedAt: null,
              },
            },
          },
        ],
      },
      select: { id: true },
    });
  }

  async notifyBranchManagerAppointed(
    tx: Prisma.TransactionClient,
    params: {
      managerId: number;
      managerName: string;
      branchId: number;
      branchName: string;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      [params.branchId],
      [params.actorId, params.managerId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'branch_manager',
      params.managerId,
      'appointed',
      params.assignmentId,
    );

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.BRANCH_MANAGER_APPOINTED,
      title: 'Branch manager appointed',
      body: `${params.managerName} is now the branch manager of ${params.branchName}.`,
      dedupeKey,
    }));

    if (params.managerId !== params.actorId) {
      drafts.push({
        userId: params.managerId,
        type: NOTIFICATION_TYPES.BRANCH_MANAGER_APPOINTED,
        title: 'Branch manager appointment',
        body: `You are now the branch manager of ${params.branchName}.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyBranchManagerDeactivated(
    tx: Prisma.TransactionClient,
    params: {
      managerId: number;
      managerName: string;
      branchIds: number[];
      branchName: string | null;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      params.branchIds,
      [params.actorId, params.managerId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'branch_manager',
      params.managerId,
      'deactivated',
      params.assignmentId,
    );

    const branchLabel = params.branchName
      ? ` of ${params.branchName}`
      : '';

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.BRANCH_MANAGER_DEACTIVATED,
      title: 'Branch manager deactivated',
      body: `${params.managerName} is no longer a branch manager${branchLabel}.`,
      dedupeKey,
    }));

    if (params.managerId !== params.actorId) {
      drafts.push({
        userId: params.managerId,
        type: NOTIFICATION_TYPES.BRANCH_MANAGER_DEACTIVATED,
        title: 'Branch manager assignment ended',
        body: `Your branch manager assignment${branchLabel} has been deactivated.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyBranchManagerTransferred(
    tx: Prisma.TransactionClient,
    params: {
      managerId: number;
      managerName: string;
      fromBranchId: number;
      fromBranchName: string;
      toBranchId: number;
      toBranchName: string;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      [params.fromBranchId, params.toBranchId],
      [params.actorId, params.managerId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'branch_manager',
      params.managerId,
      'transferred',
      params.fromBranchId,
      params.toBranchId,
      params.assignmentId,
    );

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.BRANCH_MANAGER_TRANSFERRED,
      title: 'Branch manager transferred',
      body: `${params.managerName} moved from ${params.fromBranchName} to ${params.toBranchName} as branch manager.`,
      dedupeKey,
    }));

    if (params.managerId !== params.actorId) {
      drafts.push({
        userId: params.managerId,
        type: NOTIFICATION_TYPES.BRANCH_MANAGER_TRANSFERRED,
        title: 'Branch manager transfer',
        body: `You are now the branch manager of ${params.toBranchName}, previously ${params.fromBranchName}.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyEmployeeAppointed(
    tx: Prisma.TransactionClient,
    params: {
      employeeId: number;
      employeeName: string;
      branchId: number;
      branchName: string;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      [params.branchId],
      [params.actorId, params.employeeId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'employee',
      params.employeeId,
      'appointed',
      params.assignmentId,
    );

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.EMPLOYEE_APPOINTED,
      title: 'Employee appointed',
      body: `${params.employeeName} joined ${params.branchName} as an employee.`,
      dedupeKey,
    }));

    if (params.employeeId !== params.actorId) {
      drafts.push({
        userId: params.employeeId,
        type: NOTIFICATION_TYPES.EMPLOYEE_APPOINTED,
        title: 'Employee appointment',
        body: `You are now an employee at ${params.branchName}.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyEmployeeDeactivated(
    tx: Prisma.TransactionClient,
    params: {
      employeeId: number;
      employeeName: string;
      branchIds: number[];
      branchName: string | null;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      params.branchIds,
      [params.actorId, params.employeeId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'employee',
      params.employeeId,
      'deactivated',
      params.assignmentId,
    );

    const branchLabel = params.branchName
      ? ` at ${params.branchName}`
      : '';

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.EMPLOYEE_DEACTIVATED,
      title: 'Employee deactivated',
      body: `${params.employeeName} is no longer an active employee${branchLabel}.`,
      dedupeKey,
    }));

    if (params.employeeId !== params.actorId) {
      drafts.push({
        userId: params.employeeId,
        type: NOTIFICATION_TYPES.EMPLOYEE_DEACTIVATED,
        title: 'Employee assignment ended',
        body: `Your employee assignment${branchLabel} has been deactivated.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyEmployeeJobTitleChanged(
    tx: Prisma.TransactionClient,
    params: {
      employeeId: number;
      employeeName: string;
      previousJobTitleName: string;
      jobTitleName: string;
      branchIds: number[];
      branchName: string | null;
      userJobTitleId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      params.branchIds,
      [params.actorId, params.employeeId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'employee',
      params.employeeId,
      'job_title',
      params.userJobTitleId,
    );

    const branchLabel = params.branchName
      ? ` at ${params.branchName}`
      : '';

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.EMPLOYEE_JOB_TITLE_CHANGED,
      title: 'Employee job title changed',
      body: `${params.employeeName}${branchLabel} moved from ${params.previousJobTitleName} to ${params.jobTitleName}.`,
      dedupeKey,
    }));

    if (params.employeeId !== params.actorId) {
      drafts.push({
        userId: params.employeeId,
        type: NOTIFICATION_TYPES.EMPLOYEE_JOB_TITLE_CHANGED,
        title: 'Job title changed',
        body: `Your job title changed from ${params.previousJobTitleName} to ${params.jobTitleName}.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
  }

  async notifyEmployeeBranchChanged(
    tx: Prisma.TransactionClient,
    params: {
      employeeId: number;
      employeeName: string;
      fromBranchId: number;
      fromBranchName: string;
      toBranchId: number;
      toBranchName: string;
      assignmentId: number;
      actorId: number;
    },
  ): Promise<void> {
    const recipients = await this.managementRecipients(
      tx,
      [params.fromBranchId, params.toBranchId],
      [params.actorId, params.employeeId],
    );

    const dedupeKey = this.buildDedupeKey(
      'staff',
      'employee',
      params.employeeId,
      'branch_changed',
      params.fromBranchId,
      params.toBranchId,
      params.assignmentId,
    );

    const drafts: NotificationDraft[] = recipients.map((recipient) => ({
      userId: recipient.id,
      type: NOTIFICATION_TYPES.EMPLOYEE_BRANCH_CHANGED,
      title: 'Employee branch changed',
      body: `${params.employeeName} moved from ${params.fromBranchName} to ${params.toBranchName}.`,
      dedupeKey,
    }));

    if (params.employeeId !== params.actorId) {
      drafts.push({
        userId: params.employeeId,
        type: NOTIFICATION_TYPES.EMPLOYEE_BRANCH_CHANGED,
        title: 'Branch assignment changed',
        body: `You moved from ${params.fromBranchName} to ${params.toBranchName}.`,
        dedupeKey,
      });
    }

    await this.createManyInTransaction(tx, drafts);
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
