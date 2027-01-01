ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AccessAuditLog" (
    "id" SERIAL NOT NULL,
    "actorId" INTEGER,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccessAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AccessAuditLog_actorId_createdAt_idx" ON "AccessAuditLog"("actorId", "createdAt");
CREATE INDEX "AccessAuditLog_targetType_targetId_createdAt_idx" ON "AccessAuditLog"("targetType", "targetId", "createdAt");
CREATE INDEX "AccessAuditLog_action_createdAt_idx" ON "AccessAuditLog"("action", "createdAt");

ALTER TABLE "AccessAuditLog" ADD CONSTRAINT "AccessAuditLog_actorId_fkey"
FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;