import { ConfigService } from '@nestjs/config';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';

import {
  Prisma,
  ConversationStatus,
  AttachmentStatus,
  ConversationCloseReason,
  MessageType,
} from '../generated/prisma/client.js';
import { ROLE_NAMES } from '../auth/role-names.js';
import { ChatStorageService } from './chat-storage.service.js';
import { ChatRealtimeService } from './chat-realtime.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';

@Injectable()
export class ChatService implements OnModuleInit, OnModuleDestroy {
  private cleanupInterval: ReturnType<typeof setInterval> | undefined;
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatAccess: ChatAccessService,
    private readonly configService: ConfigService,
    private readonly chatStorage: ChatStorageService,
    private readonly chatRealtime: ChatRealtimeService,
  ) {}

  onModuleInit() {
    void this.cleanupExpiredPendingAttachments().catch(() => undefined);
    this.cleanupInterval = setInterval(() => {
      void this.cleanupExpiredPendingAttachments().catch(() => undefined);
    }, 60 * 60 * 1000);
    this.cleanupInterval.unref?.();
  }

  onModuleDestroy() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
  }

  async cleanupExpiredPendingAttachments() {
    const expiredBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const attachments = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: number; storageKey: string }>>`
        SELECT "id", "storageKey"
        FROM "MessageAttachment"
        WHERE (
          "status" = 'PENDING'::"AttachmentStatus"
          AND "createdAt" < ${expiredBefore}
        ) OR (
          "status" = 'DELETED'::"AttachmentStatus"
          AND "messageId" IS NULL
        )
        ORDER BY "createdAt" ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED
      `;
      if (rows.length === 0) return [];
      const ids = rows.map((row) => row.id);
      await tx.messageAttachment.updateMany({
        where: { id: { in: ids }, status: AttachmentStatus.PENDING },
        data: { status: AttachmentStatus.DELETED },
      });
      return rows;
    });

    const results = await Promise.allSettled(
      attachments.map((attachment) => this.chatStorage.delete(attachment.storageKey)),
    );
    const successfullyDeletedIds = attachments
      .filter((_, index) => results[index].status === 'fulfilled')
      .map((attachment) => attachment.id);
    if (successfullyDeletedIds.length > 0) {
      await this.prisma.messageAttachment.deleteMany({
        where: {
          id: { in: successfullyDeletedIds },
          status: AttachmentStatus.DELETED,
          messageId: null,
        },
      });
    }
    return {
      deleted: successfullyDeletedIds.length,
      failed: results.length - successfullyDeletedIds.length,
    };
  }
 async getConversations(
  userId: number,
  page = 1,
  limit = 20,
  filters: {
    status?: ConversationStatus;
    assigned?: 'me' | 'unassigned' | 'any';
    branchId?: number;
    unreadOnly?: boolean;
    orderId?: number;
  } = {},
  staffOnly = false,
 ) {
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new BadRequestException(
      'Invalid pagination parameters',
    );
  }

  const context = await this.chatAccess.getConversationListContext(userId);
  const customer = context.roleName === ROLE_NAMES.CUSTOMER;
  if (staffOnly === customer) {
    throw new ForbiddenException('This conversation list route is not available for your role');
  }
  if (customer && (filters.assigned !== undefined || filters.branchId !== undefined || filters.unreadOnly)) {
    throw new BadRequestException('Staff conversation filters are not available to customers');
  }
  const scope = context.where;
  const conditions: Prisma.ConversationWhereInput[] = [scope];
  if (filters.status !== undefined) conditions.push({ status: filters.status });
  if (filters.orderId !== undefined) conditions.push({ orderId: filters.orderId });
  if (!customer && filters.branchId !== undefined) conditions.push({ branchId: filters.branchId });
  if (!customer && filters.assigned === 'me') conditions.push({ assignedEmployeeId: userId });
  if (!customer && filters.assigned === 'unassigned') conditions.push({ assignedEmployeeId: null });
  let unreadPageIds: number[] | undefined;
  let unreadTotal: number | undefined;
  if (!customer && filters.unreadOnly) {
    const sqlConditions: Prisma.Sql[] = [];
    if (context.roleName === ROLE_NAMES.COMPANY_OWNER) {
      sqlConditions.push(Prisma.sql`b."isActive" = true`);
    } else if (context.branchIds.length > 0) {
      sqlConditions.push(Prisma.sql`c."branchId" IN (${Prisma.join(context.branchIds)})`);
    }
    if (context.roleName === ROLE_NAMES.EMPLOYEE) {
      sqlConditions.push(Prisma.sql`(c."assignedEmployeeId" = ${userId} OR c."assignedEmployeeId" IS NULL)`);
    }
    if (filters.status !== undefined) sqlConditions.push(Prisma.sql`c."status" = ${filters.status}::"ConversationStatus"`);
    if (filters.orderId !== undefined) sqlConditions.push(Prisma.sql`c."orderId" = ${filters.orderId}`);
    if (filters.branchId !== undefined) sqlConditions.push(Prisma.sql`c."branchId" = ${filters.branchId}`);
    if (filters.assigned === 'me') sqlConditions.push(Prisma.sql`c."assignedEmployeeId" = ${userId}`);
    if (filters.assigned === 'unassigned') sqlConditions.push(Prisma.sql`c."assignedEmployeeId" IS NULL`);
    sqlConditions.push(Prisma.sql`c."messageSeq" > COALESCE(r."lastReadSeq", 0)`);
    const fromSql = Prisma.sql`
      FROM "Conversation" c
      INNER JOIN "Branch" b ON b."id" = c."branchId"
      LEFT JOIN "ConversationReadState" r
        ON r."conversationId" = c."id" AND r."userId" = ${userId}
    `;
    const whereSql = sqlConditions.length > 0 ? Prisma.join(sqlConditions, ' AND ') : Prisma.sql`TRUE`;
    if (context.roleName !== ROLE_NAMES.COMPANY_OWNER && context.branchIds.length === 0) {
      unreadPageIds = [];
      unreadTotal = 0;
    } else {
      const [pageRows, countRows] = await Promise.all([
        this.prisma.$queryRaw<Array<{ id: number }>>`
          SELECT c."id" ${fromSql}
          WHERE ${whereSql}
          ORDER BY c."lastMessageAt" DESC, c."createdAt" DESC
          LIMIT ${limit} OFFSET ${(page - 1) * limit}
        `,
        this.prisma.$queryRaw<Array<{ total: bigint }>>`
          SELECT COUNT(*) AS total ${fromSql}
          WHERE ${whereSql}
        `,
      ]);
      unreadPageIds = pageRows.map((row) => row.id);
      unreadTotal = Number(countRows[0]?.total ?? 0);
    }
    conditions.push({ id: { in: unreadPageIds ?? [] } });
  }
  const where: Prisma.ConversationWhereInput = { AND: conditions };

  const [conversations, total] = await Promise.all([
    this.prisma.conversation.findMany({
      where,
      ...(unreadPageIds === undefined ? { skip: (page - 1) * limit, take: limit } : {}),
      orderBy: [
        { lastMessageAt: 'desc' },
        { createdAt: 'desc' },
      ],
      include: {
        customer: {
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
        assignedEmployee: {
          select: {
            id: true,
            name: true,
          },
        },
        order: {
          select: {
            id: true,
          },
        },
        messages: {
          take: 1,
          orderBy: {
            seq: 'desc',
          },
          include: {
            sender: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        readStates: {
          where: {
            userId,
          },
          select: {
            lastReadSeq: true,
          },
        },
        _count: {
          select: {
            messages: true,
          },
        },
      },
    }),
    unreadTotal === undefined ? this.prisma.conversation.count({ where }) : Promise.resolve(unreadTotal),
  ]);

  const data = conversations.map((conversation) => ({
    id: conversation.id,
    orderId: conversation.orderId,
    customer: conversation.customer,
    branch: conversation.branch,
    assignedEmployee: conversation.assignedEmployee,
    status: conversation.status,
    messageSeq: conversation.messageSeq,
    lastMessageAt: conversation.lastMessageAt,
    createdAt: conversation.createdAt,
    latestMessage: conversation.messages[0] ?? null,
    unreadCount: Math.max(0, conversation.messageSeq - (conversation.readStates[0]?.lastReadSeq ?? 0)),
    messagesCount: conversation._count.messages,
  }));

  return {
    data,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

   async getConversation(userId: number, conversationId: number, staffOnly = false) {
    const customer = await this.isCustomer(userId);
    if (staffOnly === customer) {
      throw new ForbiddenException('This conversation detail route is not available for your role');
    }
    await this.chatAccess.assertCanView(userId, conversationId);
    const scope = await this.chatAccess.getConversationListScope(userId);
    const where: Prisma.ConversationWhereInput = { AND: [scope, { id: conversationId }] };

    if (customer) {
      const conversation = await this.prisma.conversation.findFirst({
        where,
        select: {
          id: true,
          orderId: true,
          status: true,
          messageSeq: true,
          lastMessageAt: true,
          createdAt: true,
          branch: { select: { id: true, name: true } },
          assignedEmployee: { select: { id: true, name: true } },
          order: { select: { id: true, orderNumber: true, status: true, placedAt: true } },
        },
      });
      if (!conversation) throw new NotFoundException('Conversation not found');
      return conversation;
    }

    const conversation = await this.prisma.conversation.findFirst({
      where,
      select: {
        id: true,
        orderId: true,
        status: true,
        messageSeq: true,
        lastMessageAt: true,
        createdAt: true,
        branch: { select: { id: true, name: true } },
        customer: { select: { id: true, name: true, phone: true } },
        assignedEmployee: { select: { id: true, name: true } },
        order: {
          select: {
            id: true,
            orderNumber: true,
            status: true,
            placedAt: true,
            deliveredAt: true,
            cancelledAt: true,
          },
        },
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }
 async createForOrder(userId: number, orderId: number) {
    await this.assertActorRoute(userId, false);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId, branch: { isActive: true } },
      select: { id: true, branchId: true, deliveredAt: true, cancelledAt: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const existingConversation = await this.prisma.conversation.findUnique({
      where: { orderId: order.id },
    });

    if (existingConversation) {
      await this.closeExpiredConversation(existingConversation.id);
      return this.prisma.conversation.findUniqueOrThrow({
        where: { id: existingConversation.id },
      });
    }

    const terminalAt = order.deliveredAt ?? order.cancelledAt;
    if (terminalAt) {
      const configuredDays = Number(
        this.configService.get<string>('CHAT_AUTO_CLOSE_DAYS') ?? '7',
      );
      const autoCloseDays = Number.isInteger(configuredDays) && configuredDays > 0 ? configuredDays : 7;
      const closeAt = terminalAt.getTime() + autoCloseDays * 24 * 60 * 60 * 1000;
      if (Date.now() >= closeAt) {
        throw new ConflictException('The chat window for this order has expired');
      }
    }

    try {
      const createdConversation = await this.prisma.$transaction(async (tx) => {
        const conversation = await tx.conversation.create({
          data: {
            orderId: order.id,
            customerId: userId,
            branchId: order.branchId,
            status: ConversationStatus.OPEN,
          },
        });

        const recipients = await tx.user.findMany({
          where: {
            isActive: true,
            id: { not: userId },
            role: {
              isActive: true,
              name: {
                in: [
                  ROLE_NAMES.EMPLOYEE,
                  ROLE_NAMES.BRANCH_MANAGER,
                  ROLE_NAMES.MULTI_BRANCH_MANAGER,
                ],
              },
            },
            OR: [
              {
                role: { name: ROLE_NAMES.EMPLOYEE },
                branches: {
                  some: {
                    branchId: order.branchId,
                    endedAt: null,
                    isOnDuty: true,
                    branch: { isActive: true },
                  },
                },
              },
              {
                role: {
                  name: {
                    in: [
                      ROLE_NAMES.BRANCH_MANAGER,
                      ROLE_NAMES.MULTI_BRANCH_MANAGER,
                    ],
                  },
                },
                branches: {
                  some: {
                    branchId: order.branchId,
                    endedAt: null,
                    branch: { isActive: true },
                  },
                },
              },
            ],
          },
          select: { id: true },
        });

        if (recipients.length > 0) {
          await tx.notification.createMany({
            data: recipients.map((recipient) => ({
              userId: recipient.id,
              orderId: order.id,
              type: 'CHAT_NEW_CONVERSATION',
              title: 'New customer conversation',
              body: 'A customer started a conversation for an order in your branch.',
              dedupeKey: [
                'chat',
                conversation.id,
                'created',
                recipient.id,
              ].join(':'),
            })),
            skipDuplicates: true,
          });
        }

        return conversation;
      });
      await this.chatRealtime.publishNewConversation(order.branchId, createdConversation);
      return createdConversation;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const conversation = await this.prisma.conversation.findUnique({
          where: { orderId: order.id },
        });

        if (conversation) {
          return conversation;
        }
      }

      throw error;
    }
  }

  async getMessages(
    userId: number,
    conversationId: number,
    afterSeq?: number,
    beforeSeq?: number,
    limit = 30,
    staffOnly = false,
  ) {
    await this.assertActorRoute(userId, staffOnly);
    await this.chatAccess.assertCanView(userId, conversationId);

    if (afterSeq !== undefined && beforeSeq !== undefined) {
      throw new BadRequestException(
        'afterSeq and beforeSeq cannot be used together',
      );
    }

    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw new BadRequestException(
        'limit must be between 1 and 100',
      );
    }

    const isAfterQuery = afterSeq !== undefined;

    const fetchedMessages = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...(isAfterQuery && {
          seq: { gt: afterSeq },
        }),
        ...(beforeSeq !== undefined && {
          seq: { lt: beforeSeq },
        }),
      },
      orderBy: {
        seq: isAfterQuery ? 'asc' : 'desc',
      },
      take: limit + 1,
      include: {
        sender: {
          select: {
            id: true,
            name: true,
          },
        },
        attachments: {
          where: {
            status: AttachmentStatus.ATTACHED,
          },
          select: {
            id: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true,
          },
        },
      },
    });

    const hasMore = fetchedMessages.length > limit;
    const messages = fetchedMessages.slice(0, limit);

    if (!isAfterQuery) {
      messages.reverse();
    }

    return {
      messages,
      meta: {
        hasMore,
        nextCursor:
          messages.length === 0
            ? null
            : isAfterQuery
              ? messages[messages.length - 1].seq
              : messages[0].seq,
      },
    };
  }

  async sendMessage(
    userId: number,
    conversationId: number,
    body: string | undefined,
    clientMessageId: string,
    attachmentIds: number[] = [],
    staffOnly = false,
  ) {
    await this.assertActorRoute(userId, staffOnly);
    await this.chatAccess.assertCanView(userId, conversationId);
    if (await this.isCustomer(userId)) {
      await this.closeExpiredConversation(conversationId);
    }
    const existingMessage = await this.prisma.message.findUnique({
      where: { conversationId_clientMessageId: { conversationId, clientMessageId } },
      include: {
        sender: { select: { id: true, name: true } },
        attachments: {
          where: { status: AttachmentStatus.ATTACHED },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
        },
      },
    });
    if (existingMessage) {
      if (existingMessage.senderId !== userId) {
        throw new ConflictException('clientMessageId has already been used');
      }
      return existingMessage;
    }
    await this.chatAccess.assertCanReply(userId, conversationId);

    let shouldBroadcast = true;
    let shouldBroadcastQueueUpdate = false;
    let managerJoinedMessage: unknown;
    const message = await this.prisma.$transaction(async (tx) => {
      const conversation = await this.assertCanReplyInTransaction(tx, userId, conversationId);
      shouldBroadcastQueueUpdate = conversation.assignedEmployeeId === null;

      const existingMessage = await tx.message.findUnique({
        where: {
          conversationId_clientMessageId: {
            conversationId,
            clientMessageId,
          },
        },
        include: {
          sender: { select: { id: true, name: true } },
          attachments: {
            where: { status: AttachmentStatus.ATTACHED },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
          },
        },
      });

      if (existingMessage) {
        shouldBroadcast = false;
        shouldBroadcastQueueUpdate = false;
        if (existingMessage.senderId !== userId) {
          throw new ConflictException('clientMessageId has already been used');
        }
        return existingMessage;
      }

      if (attachmentIds.length > 4 || new Set(attachmentIds).size !== attachmentIds.length) {
        throw new BadRequestException('A message can contain up to four unique attachments');
      }
      if (!body?.trim() && attachmentIds.length === 0) {
        throw new BadRequestException('A message must contain text or an attachment');
      }
      for (const attachmentId of attachmentIds) {
        await tx.$queryRaw`
          SELECT "id"
          FROM "MessageAttachment"
          WHERE "id" = ${attachmentId}
            AND "conversationId" = ${conversationId}
            AND "uploadedById" = ${userId}
          FOR UPDATE
        `;
      }
      const pendingAttachments = attachmentIds.length > 0
        ? await tx.messageAttachment.findMany({
            where: {
              id: { in: attachmentIds },
              conversationId,
              uploadedById: userId,
              status: AttachmentStatus.PENDING,
            },
            select: { id: true },
          })
        : [];
      if (pendingAttachments.length !== attachmentIds.length) {
        throw new ConflictException('One or more attachments are invalid or already used');
      }

      let nextSeq = conversation.messageSeq + 1;
      let managerJoinedSeq: number | null = null;
      const now = new Date();

      if (
        conversation.assignedEmployeeId === null &&
        userId !== conversation.customerId
      ) {
        const actor = await tx.user.findUnique({
          where: { id: userId },
          select: { role: { select: { name: true } } },
        });

        const managerRoles: string[] = [
          ROLE_NAMES.BRANCH_MANAGER,
          ROLE_NAMES.MULTI_BRANCH_MANAGER,
          ROLE_NAMES.COMPANY_OWNER,
        ];
        const isManager = managerRoles.includes(actor?.role.name ?? '');

        if (isManager) {
          const previousMessage = await tx.message.findFirst({
            where: {
              conversationId,
              senderId: userId,
              type: MessageType.USER,
            },
            select: { id: true },
          });

          if (!previousMessage) {
            managerJoinedSeq = nextSeq;
            nextSeq += 1;
          }
        }
      }

      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          messageSeq: nextSeq,
          lastMessageAt: now,
        },
      });

      if (managerJoinedSeq !== null) {
        managerJoinedMessage = await tx.message.create({
          data: {
            conversationId,
            seq: managerJoinedSeq,
            type: MessageType.SYSTEM,
            body: 'انضم مدير الفرع إلى المحادثة.',
          },
        });
      }

      const message = await tx.message.create({
        data: {
          conversationId,
          senderId: userId,
          seq: nextSeq,
          body: body?.trim() || null,
          clientMessageId,
        },
        include: {
          sender: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      await tx.$queryRaw`
        INSERT INTO "ConversationReadState"
          ("conversationId", "userId", "lastReadSeq", "updatedAt")
        VALUES (${conversationId}, ${userId}, ${nextSeq}, NOW())
        ON CONFLICT ("conversationId", "userId")
        DO UPDATE SET
          "lastReadSeq" = GREATEST(
            "ConversationReadState"."lastReadSeq",
            EXCLUDED."lastReadSeq"
          ),
          "updatedAt" = NOW()
      `;

      let recipientIds: number[];

      if (userId === conversation.customerId) {
        const staffRecipients = await tx.user.findMany({
          where: {
            isActive: true,
            id: { not: userId },
            role: {
              isActive: true,
              name: {
                in: [
                  ROLE_NAMES.EMPLOYEE,
                  ROLE_NAMES.BRANCH_MANAGER,
                  ROLE_NAMES.MULTI_BRANCH_MANAGER,
                ],
              },
            },
            OR: [
              ...(conversation.assignedEmployeeId !== null
                ? [{
                    id: conversation.assignedEmployeeId,
                    branches: {
                      some: {
                        branchId: conversation.branchId,
                        endedAt: null,
                        branch: { isActive: true },
                      },
                    },
                  }]
                : [{
                    role: { name: ROLE_NAMES.EMPLOYEE },
                    branches: {
                      some: {
                        branchId: conversation.branchId,
                        endedAt: null,
                        isOnDuty: true,
                        branch: { isActive: true },
                      },
                    },
                  }]),
              {
                role: {
                  name: {
                    in: [
                      ROLE_NAMES.BRANCH_MANAGER,
                      ROLE_NAMES.MULTI_BRANCH_MANAGER,
                    ],
                  },
                },
                branches: {
                  some: {
                    branchId: conversation.branchId,
                    endedAt: null,
                    branch: { isActive: true },
                  },
                },
              },
            ],
          },
          select: { id: true },
        });

        recipientIds = staffRecipients.map((recipient) => recipient.id);
      } else {
        recipientIds = [conversation.customerId];
      }

      if (recipientIds.length > 0) {
        const readStates = await tx.conversationReadState.findMany({
          where: {
            conversationId,
            userId: { in: recipientIds },
          },
          select: {
            userId: true,
            lastReadSeq: true,
          },
        });

        const lastReadSeqByUser = new Map(
          readStates.map((state) => [state.userId, state.lastReadSeq]),
        );

        const notificationDrafts = [];

        for (const recipientId of recipientIds) {
          const lastReadSeq = lastReadSeqByUser.get(recipientId) ?? 0;
          const firstUnreadMessage = await tx.message.findFirst({
            where: {
              conversationId,
              seq: { gt: lastReadSeq },
              senderId: { not: recipientId },
            },
            orderBy: { seq: 'asc' },
            select: { seq: true },
          });

          notificationDrafts.push({
            userId: recipientId,
            orderId: conversation.orderId,
            type: 'CHAT_MESSAGE',
            title: 'New chat message',
            body: 'You have a new message in a conversation.',
            dedupeKey: [
              'chat',
              conversationId,
              recipientId,
              firstUnreadMessage?.seq ?? nextSeq,
            ].join(':'),
          });
        }

        await tx.notification.createMany({
          data: notificationDrafts,
          skipDuplicates: true,
        });
      }

      if (attachmentIds.length > 0) {
        const attached = await tx.messageAttachment.updateMany({
          where: {
            id: { in: attachmentIds },
            conversationId,
            uploadedById: userId,
            status: AttachmentStatus.PENDING,
          },
          data: {
            messageId: message.id,
            status: AttachmentStatus.ATTACHED,
            attachedAt: now,
          },
        });
        if (attached.count !== attachmentIds.length) {
          throw new ConflictException('One or more attachments could not be attached');
        }
      }

      return tx.message.findUnique({
        where: { id: message.id },
        include: {
          sender: { select: { id: true, name: true } },
          attachments: {
            where: { status: AttachmentStatus.ATTACHED },
            select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
          },
        },
      });
    });
    if (shouldBroadcastQueueUpdate) {
      await this.chatRealtime.publishQueueUpdateForConversation(conversationId, {
        type: 'MESSAGE',
        seq: message?.seq,
      });
    }
    if (shouldBroadcast) {
      if (managerJoinedMessage) {
        await this.chatRealtime.publishMessage(conversationId, managerJoinedMessage);
      }
      await this.chatRealtime.publishMessage(conversationId, message);
    }
    return message;
  }
  async uploadAttachment(
    userId: number,
    conversationId: number,
    file: { buffer: Buffer; originalname: string; size: number },
    staffOnly = false,
  ) {
    await this.assertActorRoute(userId, staffOnly);
    if (!file?.buffer?.length || file.buffer.length > 5 * 1024 * 1024 || file.size !== file.buffer.length) {
      throw new BadRequestException('Attachment must be a non-empty file no larger than 5 MB');
    }
    await this.chatAccess.assertCanView(userId, conversationId);
    if (await this.isCustomer(userId)) {
      await this.closeExpiredConversation(conversationId);
    }
    await this.chatAccess.assertCanReply(userId, conversationId);

    const mimeType = this.detectAttachmentMime(file.buffer);
    if (!mimeType) {
      throw new BadRequestException('Only PDF, JPEG, PNG, and WebP files are allowed');
    }
    const storageKey = await this.chatStorage.save(file.buffer, mimeType);
    try {
      const originalName = (file.originalname.split(/[\\/]/).pop() || 'attachment')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .slice(0, 255);
      return await this.prisma.$transaction(async (tx) => {
        await this.assertCanReplyInTransaction(tx, userId, conversationId);
        const pendingCount = await tx.messageAttachment.count({
          where: { conversationId, uploadedById: userId, status: AttachmentStatus.PENDING },
        });
        if (pendingCount >= 4) {
          throw new ConflictException('You already have four pending attachments in this conversation');
        }
        return tx.messageAttachment.create({
          data: {
            conversationId,
            uploadedById: userId,
            storageKey,
            originalName,
            mimeType,
            sizeBytes: file.size,
          },
          select: { id: true, originalName: true, mimeType: true, sizeBytes: true, status: true },
        });
      });
    } catch (error) {
      await this.chatStorage.delete(storageKey);
      throw error;
    }
  }

  async getAttachment(userId: number, attachmentId: number, staffOnly = false) {
    await this.assertActorRoute(userId, staffOnly);
    const attachment = await this.prisma.messageAttachment.findUnique({
      where: { id: attachmentId },
      select: {
        id: true,
        conversationId: true,
        storageKey: true,
        originalName: true,
        mimeType: true,
        status: true,
      },
    });
    if (!attachment || attachment.status !== AttachmentStatus.ATTACHED) {
      throw new NotFoundException('Attachment not found');
    }
    await this.chatAccess.assertCanView(userId, attachment.conversationId);
    const buffer = await this.chatStorage.read(attachment.storageKey);
    return { buffer, mimeType: attachment.mimeType, originalName: attachment.originalName };
  }

  private detectAttachmentMime(buffer: Buffer): string | null {
    if (buffer.length >= 5 && buffer.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
    if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
    return null;
  }
  async markAsRead(
    userId: number,
    conversationId: number,
    upToSeq?: number,
    staffOnly = false,
  ) {
    await this.assertActorRoute(userId, staffOnly);
    await this.chatAccess.assertCanView(userId, conversationId);

    const readState = await this.prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: { messageSeq: true },
      });

      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }

      const targetSeq = Math.min(
        upToSeq ?? conversation.messageSeq,
        conversation.messageSeq,
      );

      const [readState] = await tx.$queryRaw<
        Array<{
          conversationId: number;
          userId: number;
          lastReadSeq: number;
          updatedAt: Date;
        }>
      >`
        INSERT INTO "ConversationReadState"
          ("conversationId", "userId", "lastReadSeq", "updatedAt")
        VALUES (
          ${conversationId},
          ${userId},
          ${targetSeq},
          NOW()
        )
        ON CONFLICT ("conversationId", "userId")
        DO UPDATE SET
          "lastReadSeq" = GREATEST(
            "ConversationReadState"."lastReadSeq",
            EXCLUDED."lastReadSeq"
          ),
          "updatedAt" = NOW()
        RETURNING
          "conversationId",
          "userId",
          "lastReadSeq",
          "updatedAt"
      `;

      return readState;
    });
    await this.chatRealtime.publishReadState(conversationId, readState);
    return readState;
  }
  async claimConversation(userId: number, conversationId: number) {
  await this.assertActorRoute(userId, true);
  await this.chatAccess.assertCanClaim(userId, conversationId);

  const result = await this.prisma.$transaction(async (tx) => {
    const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true },
    });
    if (!initialConversation) {
      throw new NotFoundException('Conversation not found');
    }
    await this.assertStaffMutationAccessInTransaction(
      tx,
      userId,
      initialConversation.branchId,
      'REPLY_CHATS',
    );
    await tx.$queryRaw`
      SELECT "id"
      FROM "Conversation"
      WHERE "id" = ${conversationId}
      FOR UPDATE
    `;

    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        status: true,
        assignedEmployeeId: true,
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    if (conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }

    if (conversation.assignedEmployeeId !== null) {
      throw new ConflictException(
        'Conversation has already been claimed',
      );
    }

    const assignment = await tx.conversationAssignment.create({
      data: {
        conversationId,
        employeeId: userId,
        assignedById: null,
      },
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        assignedEmployeeId: userId,
      },
    });

    await this.createSystemMessage(
      tx,
      conversationId,
      'تم استلام المحادثة بواسطة أحد أفراد فريق الفرع.',
      userId,
    );

    return assignment;
  });
    await this.chatRealtime.publishAssignmentChanged(conversationId, result);
    await this.chatRealtime.publishQueueUpdateForConversation(conversationId, result);
    return result;
}
async assignConversation(
  userId: number,
  conversationId: number,
  employeeId: number,
) {
  await this.chatAccess.assertCanManage(userId, conversationId);

  const result = await this.prisma.$transaction(async (tx) => {
    const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true },
    });
    if (!initialConversation) {
      throw new NotFoundException('Conversation not found');
    }
    await this.assertStaffMutationAccessInTransaction(
      tx,
      userId,
      initialConversation.branchId,
      'MANAGE_CHATS',
      [employeeId],
    );
    await tx.$queryRaw`
      SELECT "id"
      FROM "Conversation"
      WHERE "id" = ${conversationId}
      FOR UPDATE
    `;

    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        branchId: true,
        orderId: true,
        status: true,
        assignedEmployeeId: true,
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    if (conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }

    if (conversation.assignedEmployeeId === employeeId) {
      throw new ConflictException(
        'Conversation is already assigned to this employee',
      );
    }

    const employee = await tx.user.findFirst({
      where: {
        id: employeeId,
        isActive: true,
        role: {
          name: ROLE_NAMES.EMPLOYEE,
          isActive: true,
        },
        branches: {
          some: {
            branchId: conversation.branchId,
            endedAt: null,
            branch: {
              isActive: true,
            },
          },
        },
      },
      select: {
        id: true,
      },
    });

    if (!employee) {
      throw new NotFoundException(
        'Active employee in this branch not found',
      );
    }

    const now = new Date();

    await tx.conversationAssignment.updateMany({
      where: {
        conversationId,
        endedAt: null,
      },
      data: {
        endedAt: now,
        endReason: 'REASSIGNED',
      },
    });

    const assignment = await tx.conversationAssignment.create({
      data: {
        conversationId,
        employeeId,
        assignedById: userId,
      },
    });

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        assignedEmployeeId: employeeId,
      },
    });

    await this.createSystemMessage(
      tx,
      conversationId,
      'تم تحويل المحادثة إلى موظف آخر.',
      userId,
    );

    const assignmentRecipients = [
      ...new Set([
        employeeId,
        ...(conversation.assignedEmployeeId !== null
          ? [conversation.assignedEmployeeId]
          : []),
      ]),
    ].filter((recipientId) => recipientId !== userId);

    if (assignmentRecipients.length > 0) {
      await tx.notification.createMany({
        data: assignmentRecipients.map((recipientId) => ({
          userId: recipientId,
          orderId: conversation.orderId,
          type: 'CHAT_ASSIGNMENT',
          title: 'Conversation assignment updated',
          body: 'A conversation assignment involving you has changed.',
          dedupeKey: [
            'chat',
            conversationId,
            'assignment',
            assignment.id,
            recipientId,
          ].join(':'),
        })),
        skipDuplicates: true,
      });
    }

    return assignment;
  });
    await this.chatRealtime.publishAssignmentChanged(conversationId, result);
    await this.chatRealtime.publishQueueUpdateForConversation(conversationId, result);
    return result;
}
async unassignConversation(userId: number, conversationId: number) {
  await this.chatAccess.assertCanManage(userId, conversationId);

  const result = await this.prisma.$transaction(async (tx) => {
    const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true },
    });
    if (!initialConversation) {
      throw new NotFoundException('Conversation not found');
    }
    await this.assertStaffMutationAccessInTransaction(
      tx,
      userId,
      initialConversation.branchId,
      'MANAGE_CHATS',
    );
    await tx.$queryRaw`
      SELECT "id"
      FROM "Conversation"
      WHERE "id" = ${conversationId}
      FOR UPDATE
    `;

    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        branchId: true,
        orderId: true,
        status: true,
        assignedEmployeeId: true,
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    if (conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }

    if (conversation.assignedEmployeeId === null) {
      throw new ConflictException('Conversation is already unassigned');
    }

    const now = new Date();

    await tx.conversationAssignment.updateMany({
      where: {
        conversationId,
        endedAt: null,
      },
      data: {
        endedAt: now,
        endReason: 'UNASSIGNED',
      },
    });

    const updatedConversation = await tx.conversation.update({
      where: { id: conversationId },
      data: {
        assignedEmployeeId: null,
      },
    });

    await this.createSystemMessage(
      tx,
      conversationId,
      'عادت المحادثة إلى قائمة الانتظار.',
      userId,
    );

    if (
      conversation.assignedEmployeeId !== null &&
      conversation.assignedEmployeeId !== userId
    ) {
      await tx.notification.createMany({
        data: [{
          userId: conversation.assignedEmployeeId,
          orderId: conversation.orderId,
          type: 'CHAT_ASSIGNMENT',
          title: 'Conversation unassigned',
          body: 'A conversation assigned to you has returned to the branch queue.',
          dedupeKey: [
            'chat',
            conversationId,
            'unassigned',
            conversation.assignedEmployeeId,
            now.getTime(),
          ].join(':'),
        }],
        skipDuplicates: true,
      });
    }

    const queueRecipients = await tx.user.findMany({
      where: {
        isActive: true,
        id: { notIn: [userId, conversation.assignedEmployeeId] },
        role: {
          isActive: true,
          name: {
            in: [ROLE_NAMES.EMPLOYEE, ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER],
          },
        },
        OR: [
          {
            role: { name: ROLE_NAMES.EMPLOYEE },
            branches: {
              some: {
                branchId: conversation.branchId,
                endedAt: null,
                isOnDuty: true,
                branch: { isActive: true },
              },
            },
          },
          {
            role: { name: { in: [ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER] } },
            branches: {
              some: { branchId: conversation.branchId, endedAt: null, branch: { isActive: true } },
            },
          },
        ],
      },
      select: { id: true },
    });
    if (queueRecipients.length > 0) {
      await tx.notification.createMany({
        data: queueRecipients.map((recipient) => ({
          userId: recipient.id,
          orderId: conversation.orderId,
          type: 'CHAT_ASSIGNMENT',
          title: 'Conversation returned to queue',
          body: 'A conversation is available in your branch queue.',
          dedupeKey: ['chat', conversationId, 'queue-returned', recipient.id, now.getTime()].join(':'),
        })),
        skipDuplicates: true,
      });
    }

    return updatedConversation;
  });
    await this.chatRealtime.publishAssignmentChanged(conversationId, result);
    await this.chatRealtime.publishQueueUpdateForConversation(conversationId, result);
    return result;
}

  async closeConversation(userId: number, conversationId: number) {
    await this.chatAccess.assertCanManage(userId, conversationId);

    const result = await this.prisma.$transaction(async (tx) => {
      const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true },
    });
    if (!initialConversation) {
      throw new NotFoundException('Conversation not found');
    }
    await this.assertStaffMutationAccessInTransaction(
      tx,
      userId,
      initialConversation.branchId,
      'MANAGE_CHATS',
    );
    await tx.$queryRaw`
        SELECT "id"
        FROM "Conversation"
        WHERE "id" = ${conversationId}
        FOR UPDATE
      `;

      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: {
          id: true,
          status: true,
          messageSeq: true,
        },
      });

      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }

      if (conversation.status !== ConversationStatus.OPEN) {
        throw new ConflictException('Conversation is already closed');
      }

      const now = new Date();
      const nextSeq = conversation.messageSeq + 1;

      const updatedConversation = await tx.conversation.update({
        where: { id: conversationId },
        data: {
          status: ConversationStatus.CLOSED,
          closedAt: now,
          closedById: userId,
          closeReason: ConversationCloseReason.MANUAL,
          messageSeq: nextSeq,
          lastMessageAt: now,
        },
      });

      const message = await tx.message.create({
        data: {
          conversationId,
          seq: nextSeq,
          type: MessageType.SYSTEM,
          body: 'تم إغلاق المحادثة بواسطة الإدارة.',
        },
      });
      await this.advanceReadCursor(tx, conversationId, userId, nextSeq);

      return { conversation: updatedConversation, message };
    });
    await this.chatRealtime.publishMessage(conversationId, result.message);
    await this.chatRealtime.publishConversationUpdated(conversationId, {
      id: conversationId,
      status: result.conversation.status,
      closedAt: result.conversation.closedAt,
      closeReason: result.conversation.closeReason,
    });
    await this.chatRealtime.publishQueueUpdateForConversation(conversationId, { type: 'CLOSED' });
    return result;
  }

  async reopenConversation(userId: number, conversationId: number) {
    await this.chatAccess.assertCanManage(userId, conversationId);

    const result = await this.prisma.$transaction(async (tx) => {
      const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true },
    });
    if (!initialConversation) {
      throw new NotFoundException('Conversation not found');
    }
    await this.assertStaffMutationAccessInTransaction(
      tx,
      userId,
      initialConversation.branchId,
      'MANAGE_CHATS',
    );
    await tx.$queryRaw`
        SELECT "id"
        FROM "Conversation"
        WHERE "id" = ${conversationId}
        FOR UPDATE
      `;

      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: {
          id: true,
          status: true,
          messageSeq: true,
        },
      });

      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }

      if (conversation.status !== ConversationStatus.CLOSED) {
        throw new ConflictException('Conversation is already open');
      }

      const now = new Date();
      const nextSeq = conversation.messageSeq + 1;

      const updatedConversation = await tx.conversation.update({
        where: { id: conversationId },
        data: {
          status: ConversationStatus.OPEN,
          closedAt: null,
          closedById: null,
          closeReason: null,
          reopenedAt: now,
          messageSeq: nextSeq,
          lastMessageAt: now,
        },
      });

      const message = await tx.message.create({
        data: {
          conversationId,
          seq: nextSeq,
          type: MessageType.SYSTEM,
          body: 'تم إعادة فتح المحادثة بواسطة الإدارة.',
        },
      });
      await this.advanceReadCursor(tx, conversationId, userId, nextSeq);

      return { conversation: updatedConversation, message };
    });
    await this.chatRealtime.publishMessage(conversationId, result.message);
    await this.chatRealtime.publishConversationUpdated(conversationId, {
      id: conversationId,
      status: result.conversation.status,
      closedAt: result.conversation.closedAt,
      reopenedAt: result.conversation.reopenedAt,
      closeReason: result.conversation.closeReason,
    });
    await this.chatRealtime.publishQueueUpdateForConversation(conversationId, { type: 'REOPENED' });
    return result;
  }


  async unassignForEmployee(
    tx: Prisma.TransactionClient,
    employeeId: number,
    branchIds: number[],
    reason: 'EMPLOYEE_MOVED' | 'EMPLOYEE_DEACTIVATED',
  ): Promise<number[]> {
    const scopedBranchIds = [...new Set(branchIds)].sort((a, b) => a - b);
    if (scopedBranchIds.length === 0) return [];

    const conversations = await tx.$queryRaw<Array<{
      id: number;
      branchId: number;
      orderId: number | null;
      assignmentId: number | null;
    }>>`
      SELECT
        c."id",
        c."branchId",
        c."orderId",
        ca."id" AS "assignmentId"
      FROM "Conversation" c
      LEFT JOIN "ConversationAssignment" ca
        ON ca."conversationId" = c."id"
        AND ca."employeeId" = ${employeeId}
        AND ca."endedAt" IS NULL
      WHERE c."assignedEmployeeId" = ${employeeId}
        AND c."branchId" IN (${Prisma.join(scopedBranchIds)})
      ORDER BY c."id" ASC
      FOR UPDATE OF c
    `;
    if (conversations.length === 0) return [];

    const now = new Date();
    for (const conversation of conversations) {
      await tx.conversationAssignment.updateMany({
        where: {
          conversationId: conversation.id,
          employeeId,
          endedAt: null,
        },
        data: { endedAt: now, endReason: reason },
      });
      await tx.conversation.update({
        where: { id: conversation.id },
        data: { assignedEmployeeId: null },
      });
      await this.createSystemMessage(
        tx,
        conversation.id,
        reason === 'EMPLOYEE_MOVED'
          ? 'تم إرجاع المحادثة إلى قائمة انتظار الفرع بعد انتقال المسؤول إلى فرع آخر.'
          : 'تم إرجاع المحادثة إلى قائمة انتظار الفرع بعد إنهاء تعيين المسؤول.',
      );
    }

    const managers = await tx.user.findMany({
      where: {
        isActive: true,
        id: { not: employeeId },
        role: {
          isActive: true,
          name: {
            in: [
              ROLE_NAMES.BRANCH_MANAGER,
              ROLE_NAMES.MULTI_BRANCH_MANAGER,
              ROLE_NAMES.COMPANY_OWNER,
            ],
          },
        },
        branches: {
          some: {
            branchId: { in: scopedBranchIds },
            endedAt: null,
            branch: { isActive: true },
          },
        },
      },
      select: {
        id: true,
        branches: {
          where: { branchId: { in: scopedBranchIds }, endedAt: null },
          select: { branchId: true },
        },
      },
    });

    const notificationDrafts = conversations.flatMap((conversation) =>
      managers
        .filter((manager) => manager.branches.some((branch) => branch.branchId === conversation.branchId))
        .map((manager) => ({
          userId: manager.id,
          orderId: conversation.orderId,
          type: 'CHAT_ASSIGNMENT',
          title: 'Conversation returned to branch queue',
          body: 'A staff assignment ended and the conversation is available in the branch queue.',
          dedupeKey: [
            'chat',
            conversation.id,
            'staff-unassigned',
            reason,
            conversation.assignmentId ?? now.getTime(),
            manager.id,
          ].join(':'),
        })),
    );
    if (notificationDrafts.length > 0) {
      await tx.notification.createMany({ data: notificationDrafts, skipDuplicates: true });
    }

    return conversations.map((conversation) => conversation.id);
  }

  async revokeStaffAccess(userId: number, conversationIds: number[], disconnect = false) {
    if (disconnect) {
      await this.chatRealtime.disconnectUser(userId);
    } else {
      await this.chatRealtime.revokeUserRooms(userId);
    }
    for (const conversationId of conversationIds) {
      await this.chatRealtime.publishAssignmentChanged(conversationId, { assignedEmployeeId: null });
      await this.chatRealtime.publishQueueUpdateForConversation(conversationId, {
        type: 'STAFF_ACCESS_CHANGED',
        assignedEmployeeId: null,
      });
    }
  }
  private async createSystemMessage(
    tx: Prisma.TransactionClient,
    conversationId: number,
    body: string,
    readByUserId?: number,
  ) {
    const conversation = await tx.conversation.update({
      where: { id: conversationId },
      data: {
        messageSeq: { increment: 1 },
        lastMessageAt: new Date(),
      },
      select: { messageSeq: true },
    });
    const message = await tx.message.create({
      data: {
        conversationId,
        seq: conversation.messageSeq,
        type: MessageType.SYSTEM,
        body,
      },
    });
    if (readByUserId !== undefined) {
      await this.advanceReadCursor(tx, conversationId, readByUserId, message.seq);
    }
    return message;
  }

  private async advanceReadCursor(
    tx: Prisma.TransactionClient,
    conversationId: number,
    userId: number,
    seq: number,
  ) {
    await tx.$queryRaw`
      INSERT INTO "ConversationReadState"
        ("conversationId", "userId", "lastReadSeq", "updatedAt")
      VALUES (${conversationId}, ${userId}, ${seq}, NOW())
      ON CONFLICT ("conversationId", "userId")
      DO UPDATE SET
        "lastReadSeq" = GREATEST(
          "ConversationReadState"."lastReadSeq",
          EXCLUDED."lastReadSeq"
        ),
        "updatedAt" = NOW()
    `;
  }

  private async closeExpiredConversation(conversationId: number) {
    const configuredDays = Number(
      this.configService.get<string>('CHAT_AUTO_CLOSE_DAYS') ?? '7',
    );
    const autoCloseDays = Number.isInteger(configuredDays) && configuredDays > 0 ? configuredDays : 7;
    const isExpired = (candidate: {
      status: ConversationStatus;
      reopenedAt: Date | null;
      order: { deliveredAt: Date | null; cancelledAt: Date | null } | null;
    } | null) => {
      const terminalAt = candidate?.order?.deliveredAt ?? candidate?.order?.cancelledAt;
      const completionAt = terminalAt && candidate?.reopenedAt && candidate.reopenedAt > terminalAt
        ? candidate.reopenedAt
        : terminalAt;
      return candidate?.status === ConversationStatus.OPEN &&
        completionAt !== null && completionAt !== undefined &&
        Date.now() >= completionAt.getTime() + autoCloseDays * 24 * 60 * 60 * 1000;
    };

    const candidate = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        status: true,
        reopenedAt: true,
        order: { select: { deliveredAt: true, cancelledAt: true } },
      },
    });
    if (!isExpired(candidate)) return;

    const closedMessage = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id"
        FROM "Conversation"
        WHERE "id" = ${conversationId}
        FOR UPDATE
      `;
      const conversation = await tx.conversation.findUnique({
        where: { id: conversationId },
        select: {
          id: true,
          status: true,
          messageSeq: true,
          reopenedAt: true,
          order: { select: { deliveredAt: true, cancelledAt: true } },
        },
      });
      if (!conversation || !isExpired(conversation)) return null;

      const now = new Date();
      const nextSeq = conversation.messageSeq + 1;
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          status: ConversationStatus.CLOSED,
          closedAt: now,
          closedById: null,
          closeReason: ConversationCloseReason.ORDER_FINISHED,
          messageSeq: nextSeq,
          lastMessageAt: now,
        },
      });
      return tx.message.create({
        data: {
          conversationId,
          seq: nextSeq,
          type: MessageType.SYSTEM,
          body: 'أُغلقت المحادثة تلقائيًا بعد انتهاء فترة المتابعة للطلب.',
        },
      });
    });
    if (closedMessage) {
      await this.chatRealtime.publishMessage(conversationId, closedMessage);
      await this.chatRealtime.publishConversationUpdated(conversationId, {
        id: conversationId,
        status: ConversationStatus.CLOSED,
        closeReason: ConversationCloseReason.ORDER_FINISHED,
        closedAt: closedMessage.createdAt,
      });
      await this.chatRealtime.publishQueueUpdateForConversation(conversationId, { type: 'CLOSED' });
    }
  }
  private async assertActorRoute(userId: number, staffOnly: boolean) {
    const customer = await this.isCustomer(userId);
    if (staffOnly === customer) {
      throw new ForbiddenException('This chat route is not available for your role');
    }
  }
  private async isCustomer(userId: number): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: { select: { name: true } } },
    });
    return user?.role.name === ROLE_NAMES.CUSTOMER;
  }
  private async assertCanReplyInTransaction(
    tx: Prisma.TransactionClient,
    userId: number,
    conversationId: number,
  ) {
    const initialConversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: { branchId: true, customerId: true, assignedEmployeeId: true },
    });
    if (!initialConversation) throw new NotFoundException('Conversation not found');

    await tx.$queryRaw`
      SELECT "id"
      FROM "User"
      WHERE "id" = ${userId}
      FOR UPDATE
    `;
    const actor = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        roleId: true,
        role: { select: { name: true, isActive: true } },
      },
    });
    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    let effectiveRoleName = actor.role.name;
    if (actor.role.name === ROLE_NAMES.CUSTOMER) {
      await tx.$queryRaw`
        SELECT "id"
        FROM "Role"
        WHERE "id" = ${actor.roleId}
        FOR SHARE
      `;
      const currentActor = await tx.user.findUnique({
        where: { id: userId },
        select: { isActive: true, role: { select: { name: true, isActive: true } } },
      });
      if (!currentActor?.isActive || !currentActor.role.isActive || currentActor.role.name !== ROLE_NAMES.CUSTOMER) {
        throw new ForbiddenException('Customer access changed during the operation');
      }
      effectiveRoleName = currentActor.role.name;
      if (initialConversation.customerId !== userId) {
        throw new NotFoundException('Conversation not found');
      }
    } else {
      await this.assertStaffMutationAccessInTransaction(
        tx,
        userId,
        initialConversation.branchId,
        'REPLY_CHATS',
      );
      const currentActor = await tx.user.findUnique({
        where: { id: userId },
        select: { role: { select: { name: true } } },
      });
      effectiveRoleName = currentActor?.role.name ?? '';
      if (
        effectiveRoleName === ROLE_NAMES.EMPLOYEE &&
        initialConversation.assignedEmployeeId !== userId
      ) {
        if (initialConversation.assignedEmployeeId === null) {
          throw new ConflictException('Claim the conversation before replying');
        }
        throw new NotFoundException('Conversation not found');
      }
    }

    await tx.$queryRaw`
      SELECT "id"
      FROM "Conversation"
      WHERE "id" = ${conversationId}
      FOR UPDATE
    `;
    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        status: true,
        messageSeq: true,
        customerId: true,
        branchId: true,
        orderId: true,
        assignedEmployeeId: true,
      },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    if (conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }
    if (effectiveRoleName === ROLE_NAMES.CUSTOMER && conversation.customerId !== userId) {
      throw new NotFoundException('Conversation not found');
    }
    if (effectiveRoleName === ROLE_NAMES.EMPLOYEE && conversation.assignedEmployeeId !== userId) {
      if (conversation.assignedEmployeeId === null) {
        throw new ConflictException('Claim the conversation before replying');
      }
      throw new NotFoundException('Conversation not found');
    }
    return conversation;
  }
  private async assertStaffMutationAccessInTransaction(
    tx: Prisma.TransactionClient,
    userId: number,
    branchId: number,
    permissionCode: 'REPLY_CHATS' | 'MANAGE_CHATS',
    additionalUserIds: number[] = [],
  ) {
    const userIdsToLock = [...new Set([userId, ...additionalUserIds])].sort((a, b) => a - b);
    for (const id of userIdsToLock) {
      await tx.$queryRaw`
        SELECT "id"
        FROM "User"
        WHERE "id" = ${id}
        FOR UPDATE
      `;
    }

    const actor = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        isActive: true,
        roleId: true,
        role: { select: { name: true, isActive: true } },
      },
    });

    const allowedRoles: string[] = permissionCode === 'MANAGE_CHATS'
      ? [ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER, ROLE_NAMES.COMPANY_OWNER]
      : [ROLE_NAMES.EMPLOYEE, ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER, ROLE_NAMES.COMPANY_OWNER];

    if (!actor || !actor.isActive || !actor.role.isActive || !allowedRoles.includes(actor.role.name)) {
      throw new ConflictException('Chat access changed during the operation');
    }

    await tx.$queryRaw`
      SELECT "id"
      FROM "Role"
      WHERE "id" = ${actor.roleId}
      FOR SHARE
    `;
    const currentActor = await tx.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        roleId: true,
        role: { select: { name: true, isActive: true } },
      },
    });
    if (
      !currentActor ||
      !currentActor.isActive ||
      !currentActor.role.isActive ||
      !allowedRoles.includes(currentActor.role.name)
    ) {
      throw new ConflictException('Chat access changed during the operation');
    }

    await tx.$queryRaw`
      SELECT rp."roleId"
      FROM "RolePermission" rp
      INNER JOIN "Permission" p ON p."id" = rp."permissionId"
      WHERE rp."roleId" = ${currentActor.roleId}
        AND p."code" = ${permissionCode}
        AND p."isActive" = true
      FOR SHARE OF rp, p
    `;
    const permission = await tx.rolePermission.findFirst({
      where: {
        roleId: currentActor.roleId,
        permission: { code: permissionCode, isActive: true },
        role: { isActive: true },
      },
      select: { roleId: true },
    });

    if (!permission) {
      throw new ConflictException('Chat permission changed during the operation');
    }

    await tx.$queryRaw`
      SELECT "id"
      FROM "Branch"
      WHERE "id" = ${branchId}
        AND "isActive" = true
      FOR SHARE
    `;
    const activeBranch = await tx.branch.findFirst({
      where: { id: branchId, isActive: true },
      select: { id: true },
    });
    if (!activeBranch) {
      throw new ConflictException('Branch is inactive');
    }

    for (const additionalUserId of additionalUserIds) {
      await tx.$queryRaw`
        SELECT "id"
        FROM "UserBranch"
        WHERE "userId" = ${additionalUserId}
          AND "branchId" = ${branchId}
          AND "endedAt" IS NULL
        FOR UPDATE
      `;
    }

    if (currentActor.role.name !== ROLE_NAMES.COMPANY_OWNER) {
      await tx.$queryRaw`
        SELECT "id"
        FROM "UserBranch"
        WHERE "userId" = ${userId}
          AND "branchId" = ${branchId}
          AND "endedAt" IS NULL
        FOR UPDATE
      `;

      const membership = await tx.userBranch.findFirst({
        where: { userId, branchId, endedAt: null, branch: { isActive: true } },
        select: { id: true },
      });
      if (!membership) {
        throw new ConflictException('Branch access changed during the operation');
      }
    }
  }
}
