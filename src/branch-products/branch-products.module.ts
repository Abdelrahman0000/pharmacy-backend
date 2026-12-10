import { Module } from '@nestjs/common';
import { BranchProductsService } from './branch-products.service.js';
import { BranchProductsController } from './branch-products.controller.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [PrismaModule, AuthModule],
  providers: [BranchProductsService],
  controllers: [BranchProductsController]
})
export class BranchProductsModule {}
