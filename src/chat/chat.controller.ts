import {
  Controller,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { GetMessagesQueryDto } from './dto/get-messages-query.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { ChatService } from './chat.service.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('orders/:orderId')
  createForOrder(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
  ) {
    return this.chatService.createForOrder(req.user.userId, orderId);
  }
@Get('conversations/:conversationId/messages')
getMessages(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
  @Query() query: GetMessagesQueryDto,
) {
  return this.chatService.getMessages(
    req.user.userId,
    conversationId,
    query.afterSeq,
    query.beforeSeq,
    query.limit,
  );
}
}