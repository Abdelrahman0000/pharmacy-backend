import {
  Body,
  Controller,
  Patch,
  Get,
  Param,
  ParseIntPipe,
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
import { GetConversationsQueryDto } from './dto/get-conversations-query.dto.js';
import { GetMessagesQueryDto } from './dto/get-messages-query.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';
import { MarkAsReadDto } from './dto/mark-as-read.dto.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('orders/:orderId/conversation')
  createForOrder(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
  ) {
    return this.chatService.createForOrder(req.user.userId, orderId);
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
      { status: query.status, orderId: query.orderId },
    );
  }

  @Get('conversations/:conversationId')
  getConversation(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
  ) {
    return this.chatService.getConversation(req.user.userId, conversationId);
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
    );
  }

  @Post('conversations/:conversationId/attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  uploadAttachment(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', ParseIntPipe) conversationId: number,
    @UploadedFile() file: { buffer: Buffer; originalname: string; size: number },
  ) {
    return this.chatService.uploadAttachment(req.user.userId, conversationId, file);
  }

  @Get('attachments/:attachmentId')
  async getAttachment(
    @Req() req: AuthenticatedRequest,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
    @Res({ passthrough: true }) response: Response,
  ) {
    const attachment = await this.chatService.getAttachment(req.user.userId, attachmentId);
    response.setHeader('Content-Type', attachment.mimeType);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(attachment.originalName)}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(attachment.buffer);
  }
}
