import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { ChatModule } from '../chat/chat.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BranchManagersController } from './branch-managers.controller.js';
import { BranchManagersService } from './branch-managers.service.js';
import { EmployeesController } from './employees.controller.js';
import { EmployeesService } from './employees.service.js';

@Module({
  imports: [PrismaModule, AuthModule, NotificationsModule, ChatModule],
  controllers: [BranchManagersController, EmployeesController],
  providers: [BranchManagersService, EmployeesService],
})
export class StaffModule {}
