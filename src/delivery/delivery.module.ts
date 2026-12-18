import { Module } from '@nestjs/common';

import { DeliveryController } from './delivery.controller.js';
import { DeliveryService } from './delivery.service.js';

import { PrismaModule } from '../prisma/prisma.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { EmailModule } from '../email/email.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  imports: [
    PrismaModule,
    InventoryModule,
    EmailModule,
    SalesModule,
    NotificationsModule,
  ],
  controllers: [DeliveryController],
  providers: [DeliveryService],
})
export class DeliveryModule {}
