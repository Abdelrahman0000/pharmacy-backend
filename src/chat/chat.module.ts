import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';

import { PrismaModule } from '../prisma/prisma.module.js';
import { ChatController } from './chat.controller.js';
import { ChatStaffController } from './chat-staff.controller.js';
import { ChatService } from './chat.service.js';
import { ChatStorageService } from './chat-storage.service.js';
import { ChatGateway } from './chat.gateway.js';
import { ChatRealtimeService } from './chat-realtime.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';
import { ChatAuthService } from './chat-auth.service.js';

@Module({
  imports: [
    PrismaModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_SECRET'),
      }),
    }),
  ],
  controllers: [ChatController, ChatStaffController],
  providers: [ChatService, ChatAccessService, ChatAuthService, ChatStorageService, ChatGateway, ChatRealtimeService],
  exports: [ChatService, ChatAccessService, ChatAuthService],
})
export class ChatModule {}