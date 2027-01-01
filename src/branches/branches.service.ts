import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateBranchDto } from './dto/create-branch.dto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { UpdateBranchDto } from './dto/update-branch.dto.js';

@Injectable()
export class BranchesService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertScheduleAccess(branchId: number, userId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: { where: { endedAt: null }, select: { branchId: true } },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (actor.role.name !== 'COMPANY_OWNER' && !actor.branches.some((item) => item.branchId === branchId)) {
      throw new ForbiddenException('You are not allowed to manage this branch schedule');
    }

    await this.findOneIncludingInactive(branchId);
  }

  async getSchedule(branchId: number, userId: number) {
    await this.assertScheduleAccess(branchId, userId);
    return this.prisma.branchSchedule.findMany({
      where: { branchId },
      orderBy: [{ date: 'asc' }, { dayOfWeek: 'asc' }, { id: 'asc' }],
    });
  }

  async replaceSchedule(branchId: number, userId: number, entries: unknown) {
    await this.assertScheduleAccess(branchId, userId);

    if (!Array.isArray(entries)) {
      throw new BadRequestException('Schedule must be an array');
    }

    const normalized = entries.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw new BadRequestException('Invalid schedule entry');
      }

      const value = entry as Record<string, unknown>;
      const dayOfWeek = value.dayOfWeek;
      const date = value.date;
      const isClosed = value.isClosed === true;
      const opensAtMinutes = value.opensAtMinutes;
      const closesAtMinutes = value.closesAtMinutes;

      if ((dayOfWeek === undefined) === (date === undefined)) {
        throw new BadRequestException('Each schedule entry must target either a weekday or a date');
      }

      if (dayOfWeek !== undefined && (!Number.isInteger(dayOfWeek) || Number(dayOfWeek) < 0 || Number(dayOfWeek) > 6)) {
        throw new BadRequestException('dayOfWeek must be between 0 and 6');
      }

      if (date !== undefined && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date + 'T00:00:00.000Z').toISOString().slice(0, 10) !== date)) {
        throw new BadRequestException('date must use a valid YYYY-MM-DD value');
      }

      if (typeof value.isClosed !== 'boolean') {
        throw new BadRequestException('isClosed must be a boolean');
      }

      if (!isClosed && (
        !Number.isInteger(opensAtMinutes) ||
        !Number.isInteger(closesAtMinutes) ||
        Number(opensAtMinutes) < 0 ||
        Number(opensAtMinutes) > 1439 ||
        Number(closesAtMinutes) < 1 ||
        Number(closesAtMinutes) > 1440 ||
        Number(closesAtMinutes) <= Number(opensAtMinutes)
      )) {
        throw new BadRequestException('Open schedules require valid opening and closing minutes');
      }

      return {
        branchId,
        dayOfWeek: dayOfWeek === undefined ? null : Number(dayOfWeek),
        date: date === undefined ? null : new Date(String(date) + 'T00:00:00.000Z'),
        opensAtMinutes: isClosed ? null : Number(opensAtMinutes),
        closesAtMinutes: isClosed ? null : Number(closesAtMinutes),
        isClosed,
        note: typeof value.note === 'string' ? value.note.trim() || null : null,
      };
    });

    const keys = normalized.map((item) => item.date ? 'date:' + item.date.toISOString() : 'day:' + item.dayOfWeek);
    if (new Set(keys).size !== keys.length) {
      throw new BadRequestException('Duplicate schedule entries are not allowed');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.branchSchedule.deleteMany({ where: { branchId } });
      if (normalized.length > 0) {
        await tx.branchSchedule.createMany({ data: normalized });
      }
      return tx.branchSchedule.findMany({
        where: { branchId },
        orderBy: [{ date: 'asc' }, { dayOfWeek: 'asc' }, { id: 'asc' }],
      });
    });
  }

  async findAllActive() {
    return this.prisma.branch.findMany({
      where: { isActive: true },
    });
  }

  async findAllInactive() {
    return this.prisma.branch.findMany({
      where: { isActive: false },
    });
  }

  async findOne(id: number) {
    const branch = await this.prisma.branch.findFirst({
      where: { id, isActive: true },
    });

    if (!branch) {
      throw new NotFoundException(`Branch with ID ${id} not found`);
    }

    return branch;
  }

  async findOneIncludingInactive(id: number) {
    const branch = await this.prisma.branch.findUnique({
      where: { id },
    });

    if (!branch) {
      throw new NotFoundException(`Branch with ID ${id} not found`);
    }

    return branch;
  }

  async update(id: number, data: UpdateBranchDto) {
    await this.findOneIncludingInactive(id);

    return this.prisma.branch.update({
      where: { id },
      data,
    });
  }

  async create(createBranchDto: CreateBranchDto) {
    return this.prisma.branch.create({
      data: createBranchDto,
    });
  }

  async activate(id: number) {
    const branch = await this.findOneIncludingInactive(id);

    if (branch.isActive) {
      throw new ConflictException(`Branch with ID ${id} is already active`);
    }

    return this.prisma.branch.update({
      where: { id },
      data: { isActive: true },
    });
  }

  async remove(id: number) {
    const branch = await this.findOneIncludingInactive(id);

    if (!branch.isActive) {
      throw new ConflictException(`Branch with ID ${id} is already inactive`);
    }

    return this.prisma.branch.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
