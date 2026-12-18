-- Resolve duplicate dedupe keys before the unique index is created.
WITH "duplicates" AS (
  SELECT
    "id",
    "dedupeKey" || ':legacy:' || "id"::text AS "replacement",
    row_number() OVER (
      PARTITION BY "userId", "dedupeKey"
      ORDER BY "createdAt", "id"
    ) AS "position"
  FROM "Notification"
  WHERE "dedupeKey" IS NOT NULL
)
UPDATE "Notification" AS "notification"
SET "dedupeKey" = "duplicates"."replacement"
FROM "duplicates"
WHERE "notification"."id" = "duplicates"."id"
  AND "duplicates"."position" > 1;

-- CreateIndex
CREATE INDEX "Notification_userId_isRead_createdAt_idx" ON "Notification"("userId", "isRead", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");
