import {
  Injectable,
  NotFoundException,
  BadRequestException,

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
}