import {
  Controller,
  Param,
  ParseIntPipe,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { ChatService } from './chat.service.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('chat/staff')
@UseGuards(JwtAuthGuard)
export class ChatStaffController {
  constructor(private readonly chatService: ChatService) {}

  @Patch('conversations/:conversationId/close')
  closeConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.closeConversation(
      req.user.userId,
      conversationId,
    );
  }

  @Patch('conversations/:conversationId/reopen')
  reopenConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.reopenConversation(
      req.user.userId,
      conversationId,
    );
  }
}
