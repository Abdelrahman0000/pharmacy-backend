import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { ProductsService } from './products.service.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { FilterProductsDto } from './dto/filter-products.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  findAll() {
    return this.productsService.findAll();
  }

  @Get('filter')
  filter(@Query() query: FilterProductsDto) {
    return this.productsService.filter(query);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('VIEW_ALL_PRODUCTS')
  @Get('all')
  findAllForStaff() {
    return this.productsService.findAllForStaff();
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('VIEW_ALL_PRODUCTS')
  @Get('manage/:id')
  findOneForStaff(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.findOneForStaff(id);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.findOne(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_PRODUCTS')
  @Post()
  create(@Body() body: CreateProductDto) {
    return this.productsService.create(body);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_PRODUCTS')
  @Put(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateProductDto,
  ) {
    if (Object.keys(body).length === 0) {
      throw new BadRequestException(
        'At least one field is required to update a product',
      );
    }

    return this.productsService.update(id, body);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_PRODUCTS')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.remove(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_PRODUCTS')
  @Patch(':id/activate')
  activate(@Param('id', ParseIntPipe) id: number) {
    return this.productsService.activate(id);
  }
}
