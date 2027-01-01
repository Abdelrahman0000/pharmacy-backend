import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  ParseIntPipe,
  Put,
  Delete,
  BadRequestException,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { BranchesService } from './branches.service.js';
import { CreateBranchDto } from './dto/create-branch.dto.js';
import { UpdateBranchDto } from './dto/update-branch.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from '../auth/guards/permissions.guard.js';
import { Permissions } from '../auth/decorators/permissions.decorator.js';
@Controller('branches')
export class BranchesController {
  constructor(private readonly branchesService: BranchesService) {}

  @Get()
  async findAll() {
    return this.branchesService.findAllActive();
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Get('inactive')
  async findInactive() {
    return this.branchesService.findAllInactive();
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Post()
  async create(@Body() createBranchDto: CreateBranchDto) {
    return this.branchesService.create(createBranchDto);
  }
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Get(':id/schedule')
  getSchedule(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { user: { userId: number } },
  ) {
    return this.branchesService.getSchedule(id, req.user.userId);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Put(':id/schedule')
  replaceSchedule(
    @Param('id', ParseIntPipe) id: number,
    @Body() entries: unknown,
    @Req() req: { user: { userId: number } },
  ) {
    return this.branchesService.replaceSchedule(id, req.user.userId, entries);
  }

  @Get(':id')
  async findOne(@Param('id', ParseIntPipe) id: number) {
    return this.branchesService.findOne(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Put(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateBranchDto: UpdateBranchDto,
  ) {
    if (Object.keys(updateBranchDto).length === 0) {
      throw new BadRequestException(
        'At least one field is required to update a branch',
      );
    }
    return this.branchesService.update(id, updateBranchDto);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number) {
    return this.branchesService.remove(id);
  }

  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @Permissions('MANAGE_BRANCHES')
  @Patch(':id/activate')
  async activate(@Param('id', ParseIntPipe) id: number) {
    return this.branchesService.activate(id);
  }
}
