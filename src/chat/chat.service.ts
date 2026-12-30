import { ConfigService } from '@nestjs/config';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import {
  Prisma,
  ConversationStatus,
  AttachmentStatus,
  ConversationCloseReason,
  MessageType,
} from '../generated/prisma/client.js';
import { ROLE_NAMES } from '../auth/role-names.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatAccess: ChatAccessService,
    private readonly configService: ConfigService,
  ) {}

 async getConversations(
  userId: number,
  page = 1,
  limit = 20,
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

  const where =
    await this.chatAccess.getConversationListScope(userId);

  const [conversations, total] = await Promise.all([
    this.prisma.conversation.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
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
    this.prisma.conversation.count({ where }),
  ]);

  const unreadCounts =
    conversations.length > 0
      ? await this.prisma.message.groupBy({
          by: ['conversationId'],
          where: {
            OR: conversations.map((conversation) => ({
              conversationId: conversation.id,
              seq: {
                gt: conversation.readStates[0]?.lastReadSeq ?? 0,
              },
              senderId: {
                not: userId,
              },
            })),
          },
          _count: {
            _all: true,
          },
        })
      : [];

  const unreadCountsMap = new Map(
    unreadCounts.map((item) => [
      item.conversationId,
      item._count._all,
    ]),
  );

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
    unreadCount: unreadCountsMap.get(conversation.id) ?? 0,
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

  async createForOrder(userId: number, orderId: number) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      select: { id: true, branchId: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const existingConversation = await this.prisma.conversation.findUnique({
      where: { orderId: order.id },
    });

    if (existingConversation) {
      return existingConversation;
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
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
  ) {
    await this.chatAccess.assertCanView(userId, conversationId);
    await this.closeExpiredConversation(conversationId);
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
    body: string,
    clientMessageId: string,
  ) {
    await this.chatAccess.assertCanReply(userId, conversationId);
    await this.closeExpiredConversation(conversationId);
    await this.chatAccess.assertCanReply(userId, conversationId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id"
        FROM "Conversation"
        WHERE "id" = ${conversationId}
        FOR UPDATE
      `;

      const conversation =
        await tx.conversation.findUnique({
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

      if (!conversation) {
        throw new NotFoundException(
          'Conversation not found',
        );
      }

      if (conversation.status !== ConversationStatus.OPEN) {
        throw new ConflictException(
          'Conversation is closed',
        );
      }

      const existingMessage = await tx.message.findUnique({
        where: {
          conversationId_clientMessageId: {
            conversationId,
            clientMessageId,
          },
        },
      });

      if (existingMessage) {
        if (existingMessage.senderId !== userId) {
          throw new ConflictException(
            'clientMessageId has already been used',
          );
        }

        return existingMessage;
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
        await tx.message.create({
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
          body,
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
                ? [{ id: conversation.assignedEmployeeId }]
                : []),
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

      return message;
    });
  }

  async markAsRead(
    userId: number,
    conversationId: number,
    upToSeq?: number,
  ) {
    await this.chatAccess.assertCanView(userId, conversationId);
    await this.closeExpiredConversation(conversationId);
    await this.chatAccess.assertCanView(userId, conversationId);

    return this.prisma.$transaction(async (tx) => {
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
  }

  async claimConversation(userId: number, conversationId: number) {
  await this.chatAccess.assertCanClaim(userId, conversationId);

  return this.prisma.$transaction(async (tx) => {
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
    );

    return assignment;
  });
}
async assignConversation(
  userId: number,
  conversationId: number,
  employeeId: number,
) {
  await this.chatAccess.assertCanManage(userId, conversationId);

  return this.prisma.$transaction(async (tx) => {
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
          orderId: null,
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
}
async unassignConversation(userId: number, conversationId: number) {
  await this.chatAccess.assertCanManage(userId, conversationId);

  return this.prisma.$transaction(async (tx) => {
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
    );

    if (
      conversation.assignedEmployeeId !== null &&
      conversation.assignedEmployeeId !== userId
    ) {
      await tx.notification.createMany({
        data: [{
          userId: conversation.assignedEmployeeId,
          type: 'CHAT_ASSIGNMENT',
          title: 'Conversation unassigned',
          body: 'A conversation assigned to you has returned to the branch queue.',
          dedupeKey: [
            'chat',
            conversationId,
            'unassigned',
            conversation.assignedEmployeeId,
          ].join(':'),
        }],
        skipDuplicates: true,
      });
    }

    return updatedConversation;
  });
}

  async closeConversation(userId: number, conversationId: number) {
    await this.chatAccess.assertCanManage(userId, conversationId);

    return this.prisma.$transaction(async (tx) => {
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

      return { conversation: updatedConversation, message };
    });
  }

  async reopenConversation(userId: number, conversationId: number) {
    await this.chatAccess.assertCanManage(userId, conversationId);

    return this.prisma.$transaction(async (tx) => {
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

      return { conversation: updatedConversation, message };
    });
  }


  private async createSystemMessage(
    tx: Prisma.TransactionClient,
    conversationId: number,
    body: string,
  ) {
    const conversation = await tx.conversation.update({
      where: { id: conversationId },
      data: {
        messageSeq: { increment: 1 },
        lastMessageAt: new Date(),
      },
      select: { messageSeq: true },
    });

    return tx.message.create({
      data: {
        conversationId,
        seq: conversation.messageSeq,
        type: MessageType.SYSTEM,
        body,
      },
    });
  }

  private async closeExpiredConversation(conversationId: number) {
    const configuredDays = Number(
      this.configService.get<string>('CHAT_AUTO_CLOSE_DAYS') ?? '7',
    );
    const autoCloseDays =
      Number.isInteger(configuredDays) && configuredDays > 0
        ? configuredDays
        : 7;

    await this.prisma.$transaction(async (tx) => {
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
          order: {
            select: {
              deliveredAt: true,
            },
          },
        },
      });

      const completionAt =
        conversation?.reopenedAt ?? conversation?.order?.deliveredAt;

      if (
        !conversation ||
        conversation.status !== ConversationStatus.OPEN ||
        !completionAt
      ) {
        return;
      }

      const closeAt = new Date(
        completionAt.getTime() +
          autoCloseDays * 24 * 60 * 60 * 1000,
      );

      if (Date.now() < closeAt.getTime()) {
        return;
      }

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

      await tx.message.create({
        data: {
          conversationId,
          seq: nextSeq,
          type: MessageType.SYSTEM,
          body: 'أُغلقت المحادثة تلقائيًا بعد انتهاء فترة المتابعة للطلب.',
        },
      });
    });
  }
  private async assertStaffMutationAccessInTransaction(
    tx: Prisma.TransactionClient,
    userId: number,
    branchId: number,
    permissionCode: 'REPLY_CHATS' | 'MANAGE_CHATS',
  ) {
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

    const allowedRoles = permissionCode === 'MANAGE_CHATS'
      ? [ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER, ROLE_NAMES.COMPANY_OWNER]
      : [ROLE_NAMES.EMPLOYEE, ROLE_NAMES.BRANCH_MANAGER, ROLE_NAMES.MULTI_BRANCH_MANAGER, ROLE_NAMES.COMPANY_OWNER];

    if (!actor || !actor.isActive || !actor.role.isActive || !allowedRoles.includes(actor.role.name)) {
      throw new ConflictException('Chat access changed during the operation');
    }

    const permission = await tx.rolePermission.findFirst({
      where: {
        roleId: actor.roleId,
        permission: { code: permissionCode, isActive: true },
        role: { isActive: true },
      },
      select: { roleId: true },
    });

    if (!permission) {
      throw new ConflictException('Chat permission changed during the operation');
    }

    if (actor.role.name !== ROLE_NAMES.COMPANY_OWNER) {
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
