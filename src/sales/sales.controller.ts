import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { SalesService } from './sales.service.js';
import { CreateSaleDto } from './dto/create-sale.dto.js';
import { CreateSaleReturnDto } from './dto/create-sales-return.dto.js';
import { GetSaleDto } from './dto/get-sale.dto.js';
import { GetSaleReturnDto } from './dto/get-sale-reaturn.dto.js';

@Controller('sales')
export class SalesController {
  constructor(private readonly salesService: SalesService) {}
  @Post()
  async createSale(@Body() data: CreateSaleDto) {
    return this.salesService.createSales(data);
  }
  @Get()
  async findSaleByFilter(@Query() data: GetSaleDto) {
    return this.salesService.findAllSales(data);
  }

  @Get('returns')
  async findSaleReturnByFilter(@Query() data: GetSaleReturnDto) {
    return this.salesService.findAllSalesReturn(data);
  }
  @Get(':id')
  async findSaleById(@Param('id', ParseIntPipe) id: number) {
    return this.salesService.findSaleById(id);
  }

  @Get('returns/:id')
  async findSaleReturnById(@Param('id', ParseIntPipe) id: number) {
    return this.salesService.findSaleReturnById(id);
  }
  @Post('returns')
  async createSaleReturn(@Body() data: CreateSaleReturnDto) {
    return this.salesService.createSalesReturn(data);
  }
  @Patch(':id/cancel')
  async cancelSale(@Param('id', ParseIntPipe) id: number) {
    return this.salesService.cancelSale(id);
  }
}
