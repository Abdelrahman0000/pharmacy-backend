import { Injectable } from '@nestjs/common';
import { EmailService } from '../email/email.service.js';

@Injectable()
export class PasswordService {
  constructor(private readonly emailService: EmailService) {}

  async sendPasswordResetEmail(email: string, token: string) {
    await this.emailService.sendPasswordResetEmail(email, token);
  }
}
