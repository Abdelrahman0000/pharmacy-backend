import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { OnGatewayConnection, OnGatewayDisconnect } from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import type { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChatAccessService } from './chat-access/chat-access.service.js';

import { buildCorsOptions } from '../config/cors.js';

@WebSocketGateway({
  namespace: '/chat',
  cors: {
    origin: (origin, callback) => {
      buildCorsOptions(process.env).origin(origin, callback);
    },
    credentials: true,
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly chatAccess: ChatAccessService,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const authToken = client.handshake.auth?.token;
      const authorization = client.handshake.headers.authorization;
      const bearerToken = typeof authorization === 'string'
        ? authorization.replace(/^Bearer\s+/i, '')
        : undefined;
      const token = typeof authToken === 'string' ? authToken : bearerToken;
      if (!token) throw new Error('Missing access token');

      const payload = await this.jwtService.verifyAsync<{ sub: number; exp: number }>(token);
      if (!Number.isInteger(payload.sub) || !Number.isInteger(payload.exp)) {
        throw new Error('Invalid access token');
      }

      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          isActive: true,
          role: { select: { isActive: true } },
        },
      });
      if (!user || !user.isActive || !user.role.isActive) {
        throw new Error('User is inactive');
      }

      client.data.userId = user.id;
      const expiresIn = payload.exp * 1000 - Date.now();
      client.data.expiryTimer = setTimeout(() => {
        client.emit('auth:expired');
        client.disconnect(true);
      }, Math.max(0, expiresIn));
    } catch {
      client.emit('auth:error');
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    if (client.data.expiryTimer) {
      clearTimeout(client.data.expiryTimer as ReturnType<typeof setTimeout>);
    }
  }

  @SubscribeMessage('chat:join')
  async joinConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId?: number },
  ) {
    const conversationId = Number(payload?.conversationId);
    if (!Number.isInteger(client.data.userId)) {
      client.disconnect(true);
      return;
    }
    if (!Number.isInteger(conversationId) || conversationId < 1) {
      client.emit('chat:error', { code: 'INVALID_CONVERSATION_ID' });
      return;
    }
    try {
      await this.chatAccess.assertCanView(client.data.userId, conversationId);
      await client.join(this.roomName(conversationId));
      client.emit('chat:joined', { conversationId });
    } catch {
      client.emit('chat:error', { code: 'CONVERSATION_ACCESS_DENIED' });
    }
  }

  @SubscribeMessage('chat:leave')
  async leaveConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { conversationId?: number },
  ) {
    const conversationId = Number(payload?.conversationId);
    if (!Number.isInteger(conversationId) || conversationId < 1) return;
    await client.leave(this.roomName(conversationId));
    client.emit('chat:left', { conversationId });
  }

  @SubscribeMessage('chat:queue:join')
  async joinBranchQueue(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { branchId?: number },
  ) {
    const branchId = Number(payload?.branchId);
    if (!Number.isInteger(client.data.userId)) {
      client.disconnect(true);
      return;
    }
    if (!Number.isInteger(branchId) || branchId < 1) {
      client.emit('chat:error', { code: 'INVALID_BRANCH_ID' });
      return;
    }
    try {
      await this.chatAccess.assertCanViewBranchQueue(client.data.userId, branchId);
      await client.join(this.branchRoomName(branchId));
      client.emit('chat:queue:joined', { branchId });
    } catch {
      client.emit('chat:error', { code: 'BRANCH_QUEUE_ACCESS_DENIED' });
    }
  }

  @SubscribeMessage('chat:queue:leave')
  async leaveBranchQueue(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { branchId?: number },
  ) {
    const branchId = Number(payload?.branchId);
    if (!Number.isInteger(branchId) || branchId < 1) return;
    await client.leave(this.branchRoomName(branchId));
    client.emit('chat:queue:left', { branchId });
  }

  async publishNewConversation(branchId: number, conversation: unknown) {
    await this.emitToBranchQueue(branchId, 'chat:new-conversation', conversation);
  }

  async publishQueueUpdateForConversation(conversationId: number, update: unknown) {
    try {
      if (!this.server) return;
      const conversation = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { branchId: true },
      });
      if (conversation) {
        await this.emitToBranchQueue(conversation.branchId, 'chat:queue:updated', {
          conversationId,
          update,
        });
      }
    } catch {
      return;
    }
  }

  private async emitToBranchQueue(branchId: number, event: string, payload: unknown) {
    try {
      if (!this.server) return;
      const room = this.branchRoomName(branchId);
      const sockets = await this.server.in(room).fetchSockets();
      await Promise.all(sockets.map(async (socket) => {
        try {
          await this.chatAccess.assertCanViewBranchQueue(socket.data.userId, branchId);
        } catch {
          await socket.leave(room);
          socket.emit('chat:access-revoked', { branchId });
        }
      }));
      this.server.to(room).emit(event, payload);
    } catch {
      return;
    }
  }
  async publishConversationUpdated(conversationId: number, update: unknown) {
    try {
      if (!(await this.refreshConversationAccess(conversationId))) return;
      this.server?.to(this.roomName(conversationId)).emit('chat:conversation:updated', update);
    } catch {
      return;
    }
  }
  async publishMessage(conversationId: number, message: unknown) {
    try {
      if (!(await this.refreshConversationAccess(conversationId))) return;
      this.server?.to(this.roomName(conversationId)).emit('chat:message', message);
    } catch {
      return;
    }
  }

  async publishReadState(conversationId: number, readState: unknown) {
    try {
      if (!(await this.refreshConversationAccess(conversationId))) return;
      this.server?.to(this.roomName(conversationId)).emit('chat:read', readState);
    } catch {
      return;
    }
  }

  async publishAssignmentChanged(conversationId: number, assignment: unknown) {
    try {
      if (!(await this.refreshConversationAccess(conversationId))) return;
      this.server?.to(this.roomName(conversationId)).emit('chat:assignment', assignment);
    } catch {
      return;
    }
  }

  async disconnectUser(userId: number) {
    try {
      if (!this.server) return;
      const sockets = await this.server.fetchSockets();
      await Promise.all(
        sockets
          .filter((socket) => socket.data.userId === userId)
          .map((socket) => socket.disconnect(true)),
      );
    } catch {
      return;
    }
  }
  async revokeUserRooms(userId: number) {
    try {
      if (!this.server) return;
      const sockets = await this.server.fetchSockets();
      await Promise.all(sockets.filter((socket) => socket.data.userId === userId).map(async (socket) => {
        const rooms = [...socket.rooms].filter((room) =>
          room.startsWith('conversation:') || room.startsWith('branch:'),
        );
        await Promise.all(rooms.map((room) => socket.leave(room)));
        socket.emit('chat:access-revoked', { reason: 'STAFF_ACCESS_CHANGED' });
      }));
    } catch {
      return;
    }
  }
  async refreshConversationAccess(conversationId: number): Promise<boolean> {
    try {
      if (!this.server) return true;
      const room = this.roomName(conversationId);
      const sockets = await this.server.in(room).fetchSockets();
      await Promise.all(sockets.map(async (socket) => {
        try {
          await this.chatAccess.assertCanView(socket.data.userId, conversationId);
        } catch {
          await socket.leave(room);
          socket.emit('chat:access-revoked', { conversationId });
        }
      }));
      return true;
    } catch {
      return false;
    }
  }

  private roomName(conversationId: number) {
    return `conversation:${conversationId}`;
  }
  private branchRoomName(branchId: number) {
    return `branch:${branchId}`;
  }

}
