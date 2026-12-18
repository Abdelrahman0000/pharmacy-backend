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
import { CreateEmployeeDto } from './dto/create-employee.dto.js';
import { FindEmployeesDto } from './dto/find-employees.dto.js';
import { UpdateEmployeeDto } from './dto/update-employee.dto.js';
import { EmployeesService } from './employees.service.js';

type AuthenticatedRequest = Request & {
  user: {
    userId: number;
  };
};

@Controller('employees')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Post()
  @Permissions('MANAGE_EMPLOYEES')
  create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateEmployeeDto,
  ) {
    return this.employeesService.create(req.user.userId, dto);
  }

  @Get()
  @Permissions('MANAGE_EMPLOYEES')
  findAll(
    @Req() req: AuthenticatedRequest,
    @Query() query: FindEmployeesDto,
  ) {
    return this.employeesService.findAll(req.user.userId, query);
  }

  @Get(':id')
  @Permissions('MANAGE_EMPLOYEES')
  findOne(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.employeesService.findOne(req.user.userId, id);
  }

  @Patch(':id')
  @Permissions('MANAGE_EMPLOYEES')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEmployeeDto,
  ) {
    return this.employeesService.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @Permissions('MANAGE_EMPLOYEES')
  deactivate(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.employeesService.deactivate(req.user.userId, id);
  }
}
