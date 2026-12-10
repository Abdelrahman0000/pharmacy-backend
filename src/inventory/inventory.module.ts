import { Module } from '@nestjs/common';

import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';
import { StockRequestsService } from './stock-requests.service.js';

import { PrismaModule } from '../prisma/prisma.module.js';
import { BatchesModule } from '../batches/batches.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [PrismaModule, BatchesModule, AuthModule],
  controllers: [InventoryController],
  providers: [InventoryService, StockRequestsService],
  exports: [InventoryService, StockRequestsService],
})
export class InventoryModule {}
