import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AccessControlController } from './access-control.controller.js';
import { AccessControlService } from './access-control.service.js';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [AccessControlController],
  providers: [AccessControlService],
})
export class AccessControlModule {}
