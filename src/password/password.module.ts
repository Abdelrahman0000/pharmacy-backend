import { Module } from '@nestjs/common';
import { PasswordService } from './Password.service.js';

@Module({
  providers: [PasswordService],
  exports: [PasswordService],
})
export class PasswordModule {}
