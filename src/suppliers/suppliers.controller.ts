import { Body, Controller, Delete, Get, Param, Post, ParseIntPipe, Patch } from '@nestjs/common';
import { SuppliersService } from './suppliers.service.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { UpdateSupplierDto } from './dto/update-supplier.dto.js';

@Controller('suppliers')
export class SuppliersController {
    constructor(private readonly suppliersService: SuppliersService) {}
    @Get()
    async getAllSuppliers() {
        return this.suppliersService.getAllSuppliers();
    }
    @Get(':id')
    async getSupplierById(@Param('id', ParseIntPipe) id: number) {
        return this.suppliersService.getSupplierById(id);
    }
    @Post()
    async createSupplier(@Body() createSupplierDto: CreateSupplierDto) {
        return this.suppliersService.createSupplier(createSupplierDto);
    }
    @Patch(':id')
    async updateSupplier(
        @Param('id', ParseIntPipe) id: number,
        @Body() updateSupplierDto: UpdateSupplierDto,
    ) {
        return this.suppliersService.updateSupplier(id, updateSupplierDto);
    }
    @Delete(':id')
    async deleteSupplier(@Param('id', ParseIntPipe) id: number) {
        return this.suppliersService.deleteSupplier(id);
    }
}
