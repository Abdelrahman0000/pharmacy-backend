import { Module } from '@nestjs/common';
import { PurchasesService } from './purchases.service.js';
import { PurchasesController } from './purchases.controller.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { BatchesModule } from '../batches/batches.module.js';

@Module({
    imports: [PrismaModule , InventoryModule,BatchesModule],
  providers: [PurchasesService],
  controllers: [PurchasesController]
})
export class PurchasesModule {}
