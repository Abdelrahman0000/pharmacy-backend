import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';

import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RegisterDto } from './dto/register.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ForgotPasswordEmailDto } from './dto/forgot-password-email.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { BootstrapOwnerDto } from './dto/bootstrap-owner.dto.js';
import { AUTH_RATE_LIMITS } from './rate-limit/rate-limit.rules.js';
import { RateLimitService, clientIp } from './rate-limit/rate-limit.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @Get('session')
  async getSession(@Req() request: Request & { user: { userId: number } }) {
    return this.authService.getSession(request.user.userId);
  }

  @Post('bootstrap-owner')
  async bootstrapOwner(@Body() data: BootstrapOwnerDto, @Req() request: Request) {
    await this.rateLimit.enforce(AUTH_RATE_LIMITS.registerByIp, [
      clientIp(request),
    ]);
    return this.authService.bootstrapOwner(data);
  }

  @Post('register')
  async register(@Body() data: RegisterDto, @Req() request: Request) {
    await this.rateLimit.enforce(AUTH_RATE_LIMITS.registerByIp, [
      clientIp(request),
    ]);

    return this.authService.register(data);
  }

  @Post('verify-email')
  async verifyEmail(@Body() token: VerifyEmailDto, @Req() request: Request) {
    await this.rateLimit.enforce(AUTH_RATE_LIMITS.verifyEmailByIp, [
      clientIp(request),
    ]);
    await this.rateLimit.enforce(AUTH_RATE_LIMITS.verifyEmailByToken, [
      token.token,
    ]);

    return this.authService.verifyEmail(token);
  }

  @Post('login')
  async login(
    @Body() data: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.loginByIp,
      [clientIp(request)],
      response,
    );
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.loginByAccount,
      [data.email],
      response,
    );

    return this.authService.login(data);
  }

  @Post('forgot-password')
  async forgotPassword(
    @Body() data: ForgotPasswordEmailDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.forgotPasswordByIp,
      [clientIp(request)],
      response,
    );
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.forgotPasswordByAccount,
      [data.email],
      response,
    );

    return this.authService.forgotPassword(data);
  }

  @Post('reset-password')
  async resetPassword(
    @Body() data: ResetPasswordDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.resetPasswordByIp,
      [clientIp(request)],
      response,
    );
    await this.rateLimit.enforce(
      AUTH_RATE_LIMITS.resetPasswordByToken,
      [data.token],
      response,
    );

    return this.authService.resetPassword(data);
  }
}
