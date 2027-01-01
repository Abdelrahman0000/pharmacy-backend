import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { OrdersService } from './orders.service.js';
import { FindOrdersDto } from './dto/find-orders.dto.js';
import { FindMyOrdersDto } from './dto/find-my-orders.dto.js';
import { CancelOrderDto } from './dto/cancel-order.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('orders')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @Permissions('VIEW_ORDERS')
  findAll(@Req() req: AuthenticatedRequest, @Query() dto: FindOrdersDto) {
    return this.ordersService.findAll(req.user.userId, dto);
  }

  @Get('mine')
  findMine(@Req() req: AuthenticatedRequest, @Query() dto: FindMyOrdersDto) {
    return this.ordersService.findMine(req.user.userId, dto);
  }

  @Get('mine/:id')
  findMineById(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.ordersService.findMineById(req.user.userId, id);
  }

  @Get(':id')
  @Permissions('VIEW_ORDERS')
  findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.ordersService.findOne(req.user.userId, id);
  }

  @Patch('mine/:id/cancel')
  cancelMine(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.ordersService.cancelMine(req.user.userId, id);
  }

  @Patch(':id/cancel')
  @Permissions('MANAGE_ORDERS')
  cancelByStaff(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancelByStaff(
      req.user.userId,
      id,
      dto.reason,
    );
  }

  @Patch(':id/prepare')
  @Permissions('MANAGE_ORDERS')
  startPreparation(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.ordersService.startPreparation(req.user.userId, id);
  }

  @Patch(':id/ready')
  @Permissions('MANAGE_ORDERS')
  markReady(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.ordersService.markReady(req.user.userId, id);
  }
}
