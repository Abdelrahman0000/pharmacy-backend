import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { CartService } from './cart.service.js';
import { AddCartItemDto } from './dto/add-cart-item.dto.js';
import { UpdateCartItemDto } from './dto/update-cart-item.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('cart')
@UseGuards(JwtAuthGuard)
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  findMyCart(@Req() req: { user: { userId: number } }) {
    return this.cartService.findMyCart(req.user.userId);
  }

  @Post('items')
  addItem(
    @Body() dto: AddCartItemDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.cartService.addItem(req.user.userId, dto);
  }

  @Patch('items/:id')
  updateItem(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCartItemDto,
    @Req() req: { user: { userId: number } },
  ) {
    return this.cartService.updateItem(req.user.userId, id, dto);
  }

  @Delete('items/:id')
  removeItem(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.cartService.removeItem(req.user.userId, id);
  }

  @Delete()
  clearCart(@Req() req: { user: { userId: number } }) {
    return this.cartService.clearCart(req.user.userId);
  }
}
