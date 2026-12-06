import { Body, Controller, Post } from '@nestjs/common';
import { SalesService } from './sales.service.js';
import { CreateSaleDto } from './dto/create-sale.dto.js';
import { CreateSaleReturnDto } from './dto/create-sales-return.dto.js';

@Controller('sales')
export class SalesController {
  constructor(private readonly salesService: SalesService) {}
  @Post()
  async createSale(@Body() data: CreateSaleDto) {
    return this.salesService.createSales(data);
  }

  @Post('returns')
  async createSaleReturn(@Body() data: CreateSaleReturnDto) {
    return this.salesService.createSalesReturn(data);
  }
}
