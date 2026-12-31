import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { StockRequestsService } from './stock-requests.service.js';

import { CreateStockInRequestDto } from './dto/create-stock-in-request.dto.js';
import { CreateStockOutRequestDto } from './dto/create-stock-out-request.dto.js';
import { RejectStockRequestDto } from './dto/reject-stock-request.dto.js';
import { FilterStockRequestsDto } from './dto/filter-stock-requests.dto.js';
import { FilterStockMovementsDto } from './dto/filter-stock-movements.dto.js';
import { FilterStockLevelsDto } from './dto/filter-stock-levels.dto.js';
import { StockTransferDto } from './dto/stock-transfer.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('inventory')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class InventoryController {
  constructor(
    private readonly stockRequestsService: StockRequestsService,
  ) {}

  @Post('stock-in')
  @Permissions('CREATE_STOCK_IN_REQUEST')
  createStockInRequest(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateStockInRequestDto,
  ) {
    return this.stockRequestsService.createStockInRequest(
      req.user.userId,
      dto,
    );
  }

  @Post('stock-out')
  @Permissions('CREATE_STOCK_OUT_REQUEST')
  createStockOutRequest(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateStockOutRequestDto,
  ) {
    return this.stockRequestsService.createStockOutRequest(
      req.user.userId,
      dto,
    );
  }

  @Get('stock-levels')
  @Permissions('VIEW_BATCHES')
  findStockLevels(
    @Req() req: AuthenticatedRequest,
    @Query() filters: FilterStockLevelsDto,
  ) {
    return this.stockRequestsService.findStockLevels(req.user.userId, filters);
  }

  @Get('requests')
  @Permissions('VIEW_STOCK_REQUESTS')
  findAllRequests(
    @Req() req: AuthenticatedRequest,
    @Query() filters: FilterStockRequestsDto,
  ) {
    return this.stockRequestsService.findAllRequests(
      req.user.userId,
      filters,
    );
  }

  @Post('requests/:id/approve')
  @Permissions('APPROVE_STOCK_REQUESTS')
  approveRequest(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.stockRequestsService.approveRequest(
      req.user.userId,
      id,
    );
  }

  @Post('requests/:id/reject')
  @Permissions('REJECT_STOCK_REQUESTS')
  rejectRequest(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectStockRequestDto,
  ) {
    return this.stockRequestsService.rejectRequest(
      req.user.userId,
      id,
      dto.reason,
    );
  }

  @Post('transfer')
  @Permissions('TRANSFER_STOCK')
  transfer(
    @Req() req: AuthenticatedRequest,
    @Body() dto: StockTransferDto,
  ) {
    return this.stockRequestsService.transferStock(
      req.user.userId,
      dto.sourceBranchId,
      dto.destinationBranchId,
      dto.batchId,
      dto.quantity,
    );
  }

  @Get('movements')
  @Permissions('VIEW_INVENTORY_MOVEMENTS')
  findMovements(
    @Req() req: AuthenticatedRequest,
    @Query() filters: FilterStockMovementsDto,
  ) {
    return this.stockRequestsService.findMovements(
      req.user.userId,
      filters,
    );
  }
}
