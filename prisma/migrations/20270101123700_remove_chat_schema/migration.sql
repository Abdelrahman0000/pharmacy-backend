DROP TABLE IF EXISTS "ConversationReadState" CASCADE;
DROP TABLE IF EXISTS "ConversationAssignment" CASCADE;
DROP TABLE IF EXISTS "MessageAttachment" CASCADE;
DROP TABLE IF EXISTS "Message" CASCADE;
DROP TABLE IF EXISTS "Conversation" CASCADE;

DROP TYPE IF EXISTS "AttachmentStatus";
DROP TYPE IF EXISTS "MessageType";
DROP TYPE IF EXISTS "ConversationCloseReason";
DROP TYPE IF EXISTS "ConversationStatus";

DELETE FROM "RolePermission" WHERE "permissionId" IN (SELECT id FROM "Permission" WHERE code IN ('MANAGE_CHATS', 'REPLY_CHATS', 'VIEW_CHATS'));
DELETE FROM "Permission" WHERE code IN ('MANAGE_CHATS', 'REPLY_CHATS', 'VIEW_CHATS');
