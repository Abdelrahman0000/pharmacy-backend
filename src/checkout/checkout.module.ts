import { Module } from '@nestjs/common';

import { Clock } from '../common/clock.js';
import { CheckoutController } from './checkout.controller.js';
import { CheckoutService } from './checkout.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  imports: [PrismaModule, InventoryModule, NotificationsModule],
  controllers: [CheckoutController],
  providers: [CheckoutService, Clock],
})
export class CheckoutModule {}
