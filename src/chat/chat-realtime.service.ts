import { Injectable } from '@nestjs/common';

import { ChatGateway } from './chat.gateway.js';

@Injectable()
export class ChatRealtimeService {
  constructor(private readonly gateway: ChatGateway) {}

  publishNewConversation(branchId: number, conversation: unknown) {
    return this.gateway.publishNewConversation(branchId, conversation);
  }

  publishQueueUpdateForConversation(conversationId: number, update: unknown) {
    return this.gateway.publishQueueUpdateForConversation(conversationId, update);
  }

  publishConversationUpdated(conversationId: number, update: unknown) {
    return this.gateway.publishConversationUpdated(conversationId, update);
  }
  publishMessage(conversationId: number, message: unknown) {
    return this.gateway.publishMessage(conversationId, message);
  }

  publishReadState(conversationId: number, readState: unknown) {
    return this.gateway.publishReadState(conversationId, readState);
  }

  publishAssignmentChanged(conversationId: number, assignment: unknown) {
    return this.gateway.publishAssignmentChanged(conversationId, assignment);
  }

  refreshConversationAccess(conversationId: number) {
    return this.gateway.refreshConversationAccess(conversationId);
  }

  disconnectUser(userId: number) {
    return this.gateway.disconnectUser(userId);
  }

  revokeUserRooms(userId: number) {
    return this.gateway.revokeUserRooms(userId);
  }
}