import { Injectable, NotFoundException } from '@nestjs/common';

import { Prisma, ConversationStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class ChatService {
  constructor(private readonly prisma: PrismaService) {}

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
}