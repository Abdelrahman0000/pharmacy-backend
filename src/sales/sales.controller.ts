import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { SalesService } from './sales.service.js';
import { CreateSaleDto } from './dto/create-sale.dto.js';
import { CreateSaleReturnDto } from './dto/create-sales-return.dto.js';
import { GetSaleDto } from './dto/get-sale.dto.js';
import { GetSaleReturnDto } from './dto/get-sale-reaturn.dto.js';
import { GetSalesReportDto } from './dto/get-sales-report.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('sales')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SalesController {
  constructor(private readonly salesService: SalesService) {}

  @Post()
  @Permissions('CREATE_SALES')
  createSale(@Req() req: AuthenticatedRequest, @Body() data: CreateSaleDto) {
    return this.salesService.createSales(req.user.userId, data);
  }

  @Get()
  @Permissions('VIEW_SALES')
  findSaleByFilter(
    @Req() req: AuthenticatedRequest,
    @Query() data: GetSaleDto,
  ) {
    return this.salesService.findAllSales(req.user.userId, data);
  }

  @Get('returns')
  @Permissions('VIEW_SALES_RETURNS')
  findSaleReturnByFilter(
    @Req() req: AuthenticatedRequest,
    @Query() data: GetSaleReturnDto,
  ) {
    return this.salesService.findAllSalesReturn(req.user.userId, data);
  }

  @Get('report-summary')
  @Permissions('VIEW_SALES')
  getReportSummary(
    @Req() req: AuthenticatedRequest,
    @Query() filters: GetSalesReportDto,
  ) {
    return this.salesService.getReportSummary(req.user.userId, filters);
  }

  @Get(':id')
  @Permissions('VIEW_SALES')
  findSaleById(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.salesService.findSaleById(id, undefined, req.user.userId);
  }

  @Get('returns/:id')
  @Permissions('VIEW_SALES_RETURNS')
  findSaleReturnById(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.salesService.findSaleReturnById(id, undefined, req.user.userId);
  }

  @Post('returns')
  @Permissions('CREATE_SALES_RETURNS')
  createSaleReturn(
    @Req() req: AuthenticatedRequest,
    @Body() data: CreateSaleReturnDto,
  ) {
    return this.salesService.createSalesReturn(req.user.userId, data);
  }

  @Patch(':id/cancel')
  @Permissions('CANCEL_SALES')
  cancelSale(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.salesService.cancelSale(req.user.userId, id);
  }
}
