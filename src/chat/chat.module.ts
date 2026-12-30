import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module.js';
import { ChatController } from './chat.controller.js';
import { ChatStaffController } from './chat-staff.controller.js';
import { ChatService } from './chat.service.js';
import { ChatStorageService } from './chat-storage.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [ChatController, ChatStaffController],
  providers: [ChatService, ChatAccessService, ChatStorageService],
  exports: [ChatAccessService],
})
export class ChatModule {}