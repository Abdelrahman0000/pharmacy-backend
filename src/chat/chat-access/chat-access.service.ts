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
  const conversation = await this.authorize(
    userId,
    conversationId,
    'REPLY_CHATS',
    true,
  );

  const actor = await this.prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: {
        select: {
          name: true,
        },
      },
    },
  });

  const staffRoles: string[] = [
  ROLE_NAMES.EMPLOYEE,
  ROLE_NAMES.BRANCH_MANAGER,
  ROLE_NAMES.MULTI_BRANCH_MANAGER,
  ROLE_NAMES.COMPANY_OWNER,
];
  if (!actor || !staffRoles.includes(actor.role.name)) {
    throw new ForbiddenException(
      'Only branch staff can claim conversations',
    );
  }

  return conversation;
}
 async getConversationListScope(
  userId: number,
): Promise<Prisma.ConversationWhereInput> {
  const actor = await this.prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      roleId: true,
      isActive: true,
      role: {
        select: {
          name: true,
          isActive: true,
        },
      },
      branches: {
        where: {
          endedAt: null,
          branch: {
            isActive: true,
          },
        },
        select: {
          branchId: true,
        },
      },
    },
  });

  if (!actor || !actor.isActive || !actor.role.isActive) {
    throw new ForbiddenException('User is inactive or unavailable');
  }

  if (actor.role.name === ROLE_NAMES.CUSTOMER) {
    return {
      customerId: userId,
    };
  }

  const staffRoles: string[] = [
    ROLE_NAMES.EMPLOYEE,
    ROLE_NAMES.BRANCH_MANAGER,
    ROLE_NAMES.MULTI_BRANCH_MANAGER,
    ROLE_NAMES.COMPANY_OWNER,
  ];

  if (!staffRoles.includes(actor.role.name)) {
    throw new ForbiddenException('Role cannot access conversations');
  }

  const permissionRecord = await this.prisma.rolePermission.findFirst({
    where: {
      roleId: actor.roleId,
      role: {
        isActive: true,
      },
      permission: {
        code: 'VIEW_CHATS',
        isActive: true,
      },
    },
    select: {
      roleId: true,
    },
  });

  if (!permissionRecord) {
    throw new ForbiddenException(
      'You do not have permission to view conversations',
    );
  }

  if (actor.role.name === ROLE_NAMES.COMPANY_OWNER) {
    return {
      branch: {
        isActive: true,
      },
    };
  }

  const branchIds = actor.branches.map((branch) => branch.branchId);

  if (actor.role.name === ROLE_NAMES.EMPLOYEE) {
    return {
      branchId: {
        in: branchIds,
      },
      OR: [
        {
          assignedEmployeeId: userId,
        },
        {
          assignedEmployeeId: null,
        },
      ],
    };
  }

  return {
    branchId: {
      in: branchIds,
    },
  };
}

  private async authorize(
    userId: number,
    conversationId: number,
    permission: ChatPermission,
    requireOpen = false,
  ) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        customerId: true,
        branchId: true,
        assignedEmployeeId: true,
        status: true,
        branch: {
          select: {
            isActive: true,
          },
        },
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
        role: {
          select: {
            name: true,
            isActive: true,
          },
        },
        branches: {
          where: {
            endedAt: null,
            branch: {
              isActive: true,
            },
          },
          select: {
            branchId: true,
          },
        },
      },
    });

    if (!actor || !actor.isActive || !actor.role.isActive) {
      throw new ForbiddenException('User is inactive or unavailable');
    }

    if (actor.role.name === ROLE_NAMES.CUSTOMER) {
      if (permission === 'MANAGE_CHATS') {
        throw new ForbiddenException(
          'Customers cannot manage conversations',
        );
      }

      if (conversation.customerId !== userId) {
        throw new NotFoundException('Conversation not found');
      }

      if (requireOpen && conversation.status !== ConversationStatus.OPEN) {
        throw new ConflictException('Conversation is closed');
      }

      return conversation;
    }

    const staffRoles: string[] = [
      ROLE_NAMES.EMPLOYEE,
      ROLE_NAMES.BRANCH_MANAGER,
      ROLE_NAMES.MULTI_BRANCH_MANAGER,
      ROLE_NAMES.COMPANY_OWNER,
    ];

    if (!staffRoles.includes(actor.role.name)) {
      throw new ForbiddenException('Role cannot access conversations');
    }

    const permissionRecord = await this.prisma.rolePermission.findFirst({
      where: {
        roleId: actor.roleId,
        role: {
          isActive: true,
        },
        permission: {
          code: permission,
          isActive: true,
        },
      },
      select: {
        roleId: true,
      },
    });

    if (!permissionRecord) {
      throw new ForbiddenException(
        'You do not have permission to access this conversation',
      );
    }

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

    if (requireOpen && conversation.status !== ConversationStatus.OPEN) {
      throw new ConflictException('Conversation is closed');
    }

    return conversation;
  }
}