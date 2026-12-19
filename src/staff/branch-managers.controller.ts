import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';

import { Permissions } from '../auth/decorators/permissions.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { BranchManagersService } from './branch-managers.service.js';
import { CreateBranchManagerDto } from './dto/create-branch-manager.dto.js';
import { FindBranchManagersDto } from './dto/find-branch-managers.dto.js';
import { UpdateBranchManagerDto } from './dto/update-branch-manager.dto.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('branch-managers')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class BranchManagersController {
  constructor(
    private readonly branchManagersService: BranchManagersService,
  ) {}

  @Post()
  @Permissions('MANAGE_BRANCH_MANAGERS')
  appoint(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateBranchManagerDto,
  ) {
    return this.branchManagersService.appoint(req.user.userId, dto);
  }

  @Get()
  @Permissions('MANAGE_BRANCH_MANAGERS')
  findAll(
    @Req() req: AuthenticatedRequest,
    @Query() query: FindBranchManagersDto,
  ) {
    return this.branchManagersService.findAll(req.user.userId, query);
  }

  @Get(':id')
  @Permissions('MANAGE_BRANCH_MANAGERS')
  findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.branchManagersService.findOne(req.user.userId, id);
  }

  @Patch(':id')
  @Permissions('MANAGE_BRANCH_MANAGERS')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBranchManagerDto,
  ) {
    return this.branchManagersService.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @Permissions('MANAGE_BRANCH_MANAGERS')
  deactivate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.branchManagersService.deactivate(req.user.userId, id);
  }
}
