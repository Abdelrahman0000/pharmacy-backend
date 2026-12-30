import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module.js';
import { ChatAuthService } from './chat-auth.service.js';

@Module({
  imports: [PrismaModule],
  providers: [ChatAuthService],
  exports: [ChatAuthService],
})
export class ChatAuthModule {}