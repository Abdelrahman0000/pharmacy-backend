import {
  Body,
  Controller,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { CheckoutService } from './checkout.service.js';
import { CheckoutDto } from './dto/checkout.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('checkout')
@UseGuards(JwtAuthGuard)
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Post()
  checkout(
    @Body() dto: CheckoutDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @Req() req: { user: { userId: number } },
  ) {
    return this.checkoutService.checkout(req.user.userId, idempotencyKey, dto);
  }
}
