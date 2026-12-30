import {
  Controller,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Get,
  Query,
  UseGuards,
  Body,
  Patch
} from '@nestjs/common';
import { GetConversationsQueryDto } from './dto/get-conversations-query.dto.js';
import { Request } from 'express';
import { GetMessagesQueryDto } from './dto/get-messages-query.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { ChatService } from './chat.service.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { AssignConversationDto } from './dto/assign-conversation.dto.js';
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
@Post('conversations/:conversationId/messages')
sendMessage(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
  @Body() dto: SendMessageDto,
) {
  return this.chatService.sendMessage(
    req.user.userId,
    conversationId,
    dto.body,
    dto.clientMessageId,
  );
}
@Get('conversations')
getConversations(
  @Req() req: AuthenticatedRequest,
  @Query() query: GetConversationsQueryDto,
) {
  return this.chatService.getConversations(
    req.user.userId,
    query.page,
    query.limit,
  );
}
@Patch('conversations/:conversationId/read')
markAsRead(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
) {
  return this.chatService.markAsRead(
    req.user.userId,
    conversationId,
  );
}
@Patch('staff/conversations/:conversationId/claim')
claimConversation(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
) {
  return this.chatService.claimConversation(
    req.user.userId,
    conversationId,
  );
}
@Patch('staff/conversations/:conversationId/assign')
assignConversation(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
  @Body() dto: AssignConversationDto,
) {
  return this.chatService.assignConversation(
    req.user.userId,
    conversationId,
    dto.employeeId,
  );
}
@Patch('staff/conversations/:conversationId/unassign')
unassignConversation(
  @Req() req: AuthenticatedRequest,
  @Param('conversationId', ParseIntPipe) conversationId: number,
) {
  return this.chatService.unassignConversation(
    req.user.userId,
    conversationId,
  );
}
}