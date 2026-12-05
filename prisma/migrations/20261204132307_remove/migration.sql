-- DropForeignKey
ALTER TABLE "SalesItem" DROP CONSTRAINT "SalesItem_batchId_fkey";

-- DropIndex
DROP INDEX "SalesItem_batchId_idx";
