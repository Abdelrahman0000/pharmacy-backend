import { Module } from '@nestjs/common';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { EmailModule } from '../email/email.module.js';
import { PasswordModule } from '../password/password.module.js';

@Module({
  imports: [PrismaModule, EmailModule, PasswordModule],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
