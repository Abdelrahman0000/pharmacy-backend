import { Module } from '@nestjs/common';
import { PasswordService } from './Password.service.js';
import { EmailModule } from '../email/email.module.js';

@Module({
  imports: [EmailModule],
  providers: [PasswordService],
  exports: [PasswordService],
})
export class PasswordModule {}
