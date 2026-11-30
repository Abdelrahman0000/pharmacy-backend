import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class PurchasesService {
    constructor(private readonly prisma: PrismaService) {}
    async validateSupplier(supplierId: number) {
        const supplier = await this.prisma.supplier.findUnique({
            where: { id: supplierId },
        });

        if (!supplier) {
            throw new NotFoundException('Invalid supplier');
        }
        else if (!supplier.isActive) {
            throw new BadRequestException('Supplier is inactive');
        }
        return supplier;
    }
    
    async validateBranch(branchId: number) {
        const branch = await this.prisma.branch.findUnique({
            where: { id: branchId },
        });

        if (!branch) {
            throw new NotFoundException('Invalid branch');
        }
        else if (!branch.isActive) {
            throw new BadRequestException('Branch is inactive');
        }
        return branch;
    }

}
