import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import { SuppliersService } from './suppliers.service.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { UpdateSupplierDto } from './dto/update-supplier.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

@Controller('suppliers')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class SuppliersController {
  constructor(private readonly suppliersService: SuppliersService) {}

  @Get()
  @Permissions('VIEW_SUPPLIERS')
  getAllSuppliers() {
    return this.suppliersService.getAllSuppliers();
  }

  @Get(':id')
  @Permissions('VIEW_SUPPLIERS')
  getSupplierById(@Param('id', ParseIntPipe) id: number) {
    return this.suppliersService.getSupplierById(id);
  }

  @Post()
  @Permissions('MANAGE_SUPPLIERS')
  createSupplier(@Body() createSupplierDto: CreateSupplierDto) {
    return this.suppliersService.createSupplier(createSupplierDto);
  }

  @Patch(':id')
  @Permissions('MANAGE_SUPPLIERS')
  updateSupplier(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateSupplierDto: UpdateSupplierDto,
  ) {
    return this.suppliersService.updateSupplier(id, updateSupplierDto);
  }

  @Delete(':id')
  @Permissions('MANAGE_SUPPLIERS')
  deleteSupplier(@Param('id', ParseIntPipe) id: number) {
    return this.suppliersService.deleteSupplier(id);
  }
}
