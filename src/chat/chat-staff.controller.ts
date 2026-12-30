import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
  StreamableFile,
  Res,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { ChatService } from './chat.service.js';
import { AssignConversationDto } from './dto/assign-conversation.dto.js';
import { GetConversationsQueryDto } from './dto/get-conversations-query.dto.js';
import { GetMessagesQueryDto } from './dto/get-messages-query.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { MarkAsReadDto } from './dto/mark-as-read.dto.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('chat/staff')
@UseGuards(JwtAuthGuard)
export class ChatStaffController {
  constructor(private readonly chatService: ChatService) {}

  @Get('conversations')
  getConversations(
    @Req() req: AuthenticatedRequest,
    @Query() query: GetConversationsQueryDto,
  ) {
    return this.chatService.getConversations(
      req.user.userId,
      query.page,
      query.limit,
      {
        status: query.status,
        assigned: query.assigned,
        branchId: query.branchId,
        unreadOnly: query.unreadOnly,
        orderId: query.orderId,
      },
      true,
    );
  }

  @Get('conversations/:conversationId')
  getConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.getConversation(req.user.userId, conversationId, true);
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
      true,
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
      dto.attachmentIds,
      true,
    );
  }

  @Patch('conversations/:conversationId/read')
  markAsRead(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
    @Body() dto: MarkAsReadDto,
  ) {
    return this.chatService.markAsRead(
      req.user.userId,
      conversationId,
      dto.upToSeq,
      true,
    );
  }

  @Patch('conversations/:conversationId/claim')
  claimConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.claimConversation(req.user.userId, conversationId);
  }

  @Patch('conversations/:conversationId/assign')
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

  @Patch('conversations/:conversationId/unassign')
  unassignConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.unassignConversation(req.user.userId, conversationId);
  }

  @Patch('conversations/:conversationId/close')
  closeConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.closeConversation(req.user.userId, conversationId);
  }

  @Patch('conversations/:conversationId/reopen')
  reopenConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.reopenConversation(req.user.userId, conversationId);
  }

  @Post('conversations/:conversationId/attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  uploadAttachment(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
    @UploadedFile() file: { buffer: Buffer; originalname: string; size: number },
  ) {
    return this.chatService.uploadAttachment(req.user.userId, conversationId, file, true);
  }

  @Get('attachments/:attachmentId')
  async getAttachment(
    @Req() req: AuthenticatedRequest,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
    @Res({ passthrough: true }) response: Response,
  ) {
    const attachment = await this.chatService.getAttachment(req.user.userId, attachmentId, true);
    response.setHeader('Content-Type', attachment.mimeType);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(attachment.originalName)}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(attachment.buffer);
  }
}
