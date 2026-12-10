import { Body, Controller, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}
  @Post('register')
  async register(@Body() data: RegisterDto) {
    return this.authService.register(data);
  }
  @Post('verify-email')
  async verifyEmail(@Body() token: VerifyEmailDto) {
    return this.authService.verifyEmail(token);
  }
  @Post('resend-verification')
  async resendVerification(@Body() data: ResendVerificationDto) {
    return this.authService.resendVerification(data);
  }
  @Post('login')
  async login(@Body() data: LoginDto) {
    return this.authService.login(data);
  }
  @Post('forgot-password')
  async forgotPassword(@Body() data: ForgotPasswordEmailDto) {
    return this.authService.forgotPassword(data);
  }
  @Post('reset-password')
  async resetPassword(@Body() data: ResetPasswordDto) {
    return this.authService.resetPassword(data);
  }
}
