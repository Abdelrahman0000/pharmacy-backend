import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { ProductsService } from './products.service.js';
import { ProductsController } from './products.controller.js';

@Module({
  imports: [PrismaModule, AuthModule],
  providers: [ProductsService],
  controllers: [ProductsController],
})
export class ProductsModule {}