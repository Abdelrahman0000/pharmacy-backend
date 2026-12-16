import { Module } from '@nestjs/common';

import { DeliveryController } from './delivery.controller.js';
import { DeliveryService } from './delivery.service.js';

import { PrismaModule } from '../prisma/prisma.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { EmailModule } from '../email/email.module.js';

@Module({
  imports: [PrismaModule, InventoryModule, EmailModule],
  controllers: [DeliveryController],
  providers: [DeliveryService],
})
export class DeliveryModule {}
