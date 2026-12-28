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
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatAccess: ChatAccessService,
  ) {}
  async createForOrder(userId: number, orderId: number) {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        userId,
      },
      select: {
        id: true,
        branchId: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const existingConversation =
      await this.prisma.conversation.findUnique({
        where: {
          orderId: order.id,
        },
      });

    if (existingConversation) {
      return existingConversation;
    }

    try {
      return await this.prisma.conversation.create({
        data: {
          orderId: order.id,
          customerId: userId,
          branchId: order.branchId,
          status: ConversationStatus.OPEN,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const conversation = await this.prisma.conversation.findUnique({
          where: {
            orderId: order.id,
          },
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
    throw new BadRequestException('limit must be between 1 and 100');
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

  return this.prisma.$transaction(async (tx) => {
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
      throw new ConflictException('Conversation is closed');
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

    const nextSeq = conversation.messageSeq + 1;
    const now = new Date();

    await tx.conversation.update({
      where: { id: conversationId },
      data: {
        messageSeq: nextSeq,
        lastMessageAt: now,
      },
    });

    return tx.message.create({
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
  });
}
}