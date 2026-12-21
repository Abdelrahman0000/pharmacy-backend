UPDATE "User" AS u
SET "email" = lower(btrim(u."email"))
WHERE u."email" <> lower(btrim(u."email"))
  AND NOT EXISTS (
    SELECT 1
    FROM "User" AS other
    WHERE other."id" <> u."id"
      AND lower(btrim(other."email")) = lower(btrim(u."email"))
  );

CREATE UNIQUE INDEX "User_email_lower_key" ON "User" (lower("email"));
