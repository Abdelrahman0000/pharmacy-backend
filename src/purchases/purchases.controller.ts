import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { PurchasesService } from './purchases.service.js';
import { GetPurchasesDto } from './dto/get-purchases.dto.js';
import { CreatePurchaseDto } from './dto/create-purchase.dto.js';
import { UpdatePurchaseDto } from './dto/update-purchase.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('purchases')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PurchasesController {
  constructor(private readonly purchaseService: PurchasesService) {}

  @Get()
  @Permissions('VIEW_PURCHASES')
  findAll(@Req() req: AuthenticatedRequest, @Query() query: GetPurchasesDto) {
    return this.purchaseService.findAllPurchases(req.user.userId, query);
  }

  @Get(':id')
  @Permissions('VIEW_PURCHASES')
  findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.purchaseService.findPurchaseById(req.user.userId, id);
  }

  @Post()
  @Permissions('CREATE_PURCHASES')
  createPurchase(
    @Req() req: AuthenticatedRequest,
    @Body() query: CreatePurchaseDto,
  ) {
    return this.purchaseService.createPurchase(req.user.userId, query);
  }

  @Put(':id')
  @Permissions('UPDATE_PURCHASES')
  updatePurchase(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() query: UpdatePurchaseDto,
  ) {
    return this.purchaseService.updatePurchase(req.user.userId, id, query);
  }

  @Post(':id/approve')
  @Permissions('APPROVE_PURCHASES')
  approvePurchase(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.purchaseService.approvePurchase(req.user.userId, id);
  }

  @Delete(':id')
  @Permissions('CANCEL_PURCHASES')
  cancelPurchase(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.purchaseService.cancelPurchase(req.user.userId, id);
  }
}
