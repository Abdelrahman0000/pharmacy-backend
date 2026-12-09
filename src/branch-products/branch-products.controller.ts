import {
  Controller,
  Get,
  ParseIntPipe,
  Param,
  Post,
  Body,
  Put,
  Delete,
  UseGuards,
  Req,
} from '@nestjs/common';
import { BranchProductsService } from './branch-products.service.js';
import { CreateBranchProductDto } from './dto/create-branch-product.dto.js';
import { UpdateBranchProductDto } from './dto/update-branch-product.dto.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

@Controller('branch-products')
export class BranchProductsController {
  constructor(private readonly branchProductsService: BranchProductsService) {}

  @Get()
  async findAll() {
    return this.branchProductsService.findAll();
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCH_PRODUCTS')
  @Get('manage')
  async findAllForManagement(
    @Req()
    req: {
      user: { roleId: number; branchIds: number[] };
    },
  ) {
    return this.branchProductsService.findAllForManagement(
      req.user.roleId,
      req.user.branchIds,
    );
  }

  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return this.branchProductsService.findOne(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCH_PRODUCTS')
  @Post()
  async create(
    @Body() createBranchProductDto: CreateBranchProductDto,
    @Req()
    req: {
      user: { roleId: number; branchIds: number[] };
    },
  ) {
    return this.branchProductsService.create(
      createBranchProductDto,
      req.user.roleId,
      req.user.branchIds,
    );
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCH_PRODUCTS')
  @Put(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateBranchProductDto: UpdateBranchProductDto,
    @Req()
    req: {
      user: { roleId: number; branchIds: number[] };
    },
  ) {
    return this.branchProductsService.update(
      id,
      updateBranchProductDto,
      req.user.roleId,
      req.user.branchIds,
    );
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCH_PRODUCTS')
  @Delete(':id')
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Req()
    req: {
      user: { roleId: number; branchIds: number[] };
    },
  ) {
    return this.branchProductsService.remove(
      id,
      req.user.roleId,
      req.user.branchIds,
    );
  }
}
