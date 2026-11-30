import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { UpdateSupplierDto } from './dto/update-supplier.dto.js';


@Injectable()
export class SuppliersService {
    constructor(private readonly prisma: PrismaService) {}
    async createSupplier(data: CreateSupplierDto) {
        return await this.prisma.supplier.create({ data });
    }
    async getAllSuppliers() {
        return await this.prisma.supplier.findMany({where: { isActive: true }});
    }
    async getSupplierById(id: number) {
        const supplier = await this.prisma.supplier.findUnique({ where: { id } });
        if (!supplier) {
            throw new NotFoundException('Supplier not found');
        }
        return supplier;
    }
    async updateSupplier(id: number, data: UpdateSupplierDto) {
        await this.getSupplierById(id);
        return await this.prisma.supplier.update({
            where: { id },
            data,
        });
    }
    async deleteSupplier(id: number) {
    await this.prisma.supplier.updateMany({
        where: {
            id,
            isActive: true,
        },
        data: {
            isActive: false,
        },
    });

    const supplier = await this.prisma.supplier.findUnique({
        where: { id },
    });

    if (!supplier) {
        throw new NotFoundException('Supplier not found');
    }

    return supplier;
}
}
