import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { BatchesService } from './batches.service.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('batches')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BatchesController {
  constructor(private readonly batchesService: BatchesService) {}

  @Get()
  @Permissions('VIEW_BATCHES')
  findAll(@Req() req: AuthenticatedRequest) {
    return this.batchesService.findAll(req.user.userId);
  }

  @Get(':id')
  @Permissions('VIEW_BATCHES')
  findOne(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.batchesService.findOne(id, req.user.userId);
  }

  @Put(':id')
  @Permissions('MANAGE_BATCHES')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateBatchDto: UpdateBatchDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.batchesService.update(id, updateBatchDto, req.user.userId);
  }
}
