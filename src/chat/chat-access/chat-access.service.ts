import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ROLE_NAMES } from '../../auth/role-names.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  ConversationStatus,
  Prisma,
} from '../../generated/prisma/client.js';

type ChatPermission = 'VIEW_CHATS' | 'REPLY_CHATS' | 'MANAGE_CHATS';

const STAFF_ROLES: string[] = [
  ROLE_NAMES.EMPLOYEE,
  ROLE_NAMES.BRANCH_MANAGER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
  ROLE_NAMES.COMPANY_OWNER,
];

const MANAGEMENT_ROLES: string[] = [
  ROLE_NAMES.BRANCH_MANAGER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
  ROLE_NAMES.COMPANY_OWNER,
];

@Injectable()
export class ChatAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCanView(userId: number, conversationId: number) {
    return this.authorize(userId, conversationId, 'VIEW_CHATS');
  }

  async assertCanReply(userId: number, conversationId: number) {
    return this.authorize(userId, conversationId, 'REPLY_CHATS', true);
  }

  async assertCanManage(userId: number, conversationId: number) {
    return this.authorize(userId, conversationId, 'MANAGE_CHATS');
  }

  async assertCanClaim(userId: number, conversationId: number) {
    return this.authorize(userId, conversationId, 'REPLY_CHATS', true, true);
  }

  async getConversationListContext(userId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        roleId: true,
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: { endedAt: null, branch: { isActive: true } },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }
    if (actor.role.name === ROLE_NAMES.CUSTOMER) {
      return { where: { customerId: userId }, roleName: actor.role.name, branchIds: [] as number[] };
    }
    if (!STAFF_ROLES.includes(actor.role.name)) {
      throw new ForbiddenException('Role cannot access conversations');
    }
    await this.assertPermission(actor.roleId, 'VIEW_CHATS');
    const branchIds = actor.branches.map((branch) => branch.branchId);
    if (actor.role.name === ROLE_NAMES.COMPANY_OWNER) {
      return { where: { branch: { isActive: true } }, roleName: actor.role.name, branchIds };
    }
    if (actor.role.name === ROLE_NAMES.EMPLOYEE) {
      return {
        where: {
          branchId: { in: branchIds },
          OR: [
            { assignedEmployeeId: userId },
            { assignedEmployeeId: null },
          ],
        },
        roleName: actor.role.name,
        branchIds,
      };
    }
    return { where: { branchId: { in: branchIds } }, roleName: actor.role.name, branchIds };
  }

  async getConversationListScope(userId: number): Promise<Prisma.ConversationWhereInput> {
    return (await this.getConversationListContext(userId)).where;
  }
  async assertCanViewBranchQueue(userId: number, branchId: number) {
    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        roleId: true,
        isActive: true,
        role: { select: { name: true, isActive: true } },
      },
    });
    if (!actor || !actor.isActive || !actor.role.isActive || !STAFF_ROLES.includes(actor.role.name)) {
      throw new ForbiddenException('Staff access is required for the chat queue');
    }
    await this.assertPermission(actor.roleId, 'VIEW_CHATS');
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, isActive: true },
      select: { id: true },
    });
    if (!branch) throw new NotFoundException('Branch not found');
    if (actor.role.name === ROLE_NAMES.COMPANY_OWNER) return true;
    const membership = await this.prisma.userBranch.findFirst({
      where: {
        userId,
        branchId,
        endedAt: null,
        branch: { isActive: true },
        ...(actor.role.name === ROLE_NAMES.EMPLOYEE ? { isOnDuty: true } : {}),
      },
      select: { id: true },
    });
    if (!membership) throw new ForbiddenException('You are not eligible for this branch queue');
    return true;
  }
  private async assertPermission(roleId: number, permission: ChatPermission) {
    const permissionRecord = await this.prisma.rolePermission.findFirst({
      where: {
        roleId,
        role: { isActive: true },
        permission: { code: permission, isActive: true },
      },
      select: { roleId: true },
    });

    if (!permissionRecord) {
      throw new ForbiddenException(
        'You do not have permission to access this conversation',
      );
    }
  }

  private async authorize(
    userId: number,
    conversationId: number,
    permission: ChatPermission,
    requireOpen = false,
    allowUnassignedEmployee = false,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        customerId: true,
        branchId: true,
        assignedEmployeeId: true,
        status: true,
        branch: { select: { isActive: true } },
      },
    });

    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }

    const actor = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        roleId: true,
        isActive: true,
        role: { select: { name: true, isActive: true } },
        branches: {
          where: { endedAt: null, branch: { isActive: true } },
          select: { branchId: true },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (actor.role.name === ROLE_NAMES.CUSTOMER) {
      if (permission === 'MANAGE_CHATS') {
        throw new ForbiddenException('Customers cannot manage conversations');
      }

      if (conversation.customerId !== userId) {
        throw new NotFoundException('Conversation not found');
      }

      if (requireOpen && conversation.status !== ConversationStatus.OPEN) {
        throw new ConflictException('Conversation is closed');
      }

      return conversation;
    }

    if (!STAFF_ROLES.includes(actor.role.name)) {
      throw new ForbiddenException('Role cannot access conversations');
    }

    if (permission === 'MANAGE_CHATS' && !MANAGEMENT_ROLES.includes(actor.role.name)) {
      throw new ForbiddenException('Only managers can manage conversations');
    }

    await this.assertPermission(actor.roleId, permission);

    if (actor.role.name !== ROLE_NAMES.COMPANY_OWNER) {
      const hasBranchAccess = actor.branches.some(
        (branch) => branch.branchId === conversation.branchId,
      );

      if (!hasBranchAccess) {
        throw new NotFoundException('Conversation not found');
      }
    }

    if (!conversation.branch.isActive) {
      throw new NotFoundException('Conversation not found');
    }

    if (actor.role.name === ROLE_NAMES.EMPLOYEE) {
      const assignedToAnotherEmployee =
        conversation.assignedEmployeeId !== null &&
        conversation.assignedEmployeeId !== userId;
      const isUnassigned = conversation.assignedEmployeeId === null;

      if (assignedToAnotherEmployee) {
        throw new NotFoundException('Conversation not found');
      }
      if (isUnassigned && permission !== 'VIEW_CHATS' && !allowUnassignedEmployee) {
        throw new ConflictException('Claim the conversation before replying');
      }
    }

    if (requireOpen && conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }

    return conversation;
  }
}
