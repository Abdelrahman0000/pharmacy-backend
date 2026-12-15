import { Module } from '@nestjs/common';

import { DeliveryController } from './delivery.controller.js';
import { DeliveryService } from './delivery.service.js';

import { PrismaModule } from '../prisma/prisma.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';

@Module({
  imports: [PrismaModule, InventoryModule],
  controllers: [DeliveryController],
  providers: [DeliveryService],
})
export class DeliveryModule {}
