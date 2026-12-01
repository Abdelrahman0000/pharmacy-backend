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
} from '@nestjs/common';
import { PurchasesService } from './purchases.service.js';
import { GetPurchasesDto } from './dto/get-purchases.dto.js';
import { CreatePurchaseDto } from './dto/create-purchase.dto.js';
import { UpdatePurchaseDto } from './dto/update-purchase.dto.js';

@Controller('purchases')
export class PurchasesController {
  constructor(private readonly purchaseService: PurchasesService) {}

  @Get()
  async findAll(@Query() query: GetPurchasesDto) {
    return await this.purchaseService.findAllPurchases(query);
  }
  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return await this.purchaseService.findPurchaseById(id);
  }
  @Put(':id')
  async updatePurchase(
    @Param('id', ParseIntPipe) id: number,
    @Body() query: UpdatePurchaseDto,
  ) {
    return await this.purchaseService.updatePurchase(id, query);
  }

  @Post()
  async createPurchase(@Body() query: CreatePurchaseDto) {
    return await this.purchaseService.createPurchase(query);
  }
  @Post(':id/approve')
  async approvePurchase(@Param('id', ParseIntPipe) id: number) {
    return await this.purchaseService.approvePurchase(id);
  }
  @Delete(':id')
  async cancelPurchase(@Param('id', ParseIntPipe) id: number) {
    return await this.purchaseService.cancelPurchase(id);
  }
}
