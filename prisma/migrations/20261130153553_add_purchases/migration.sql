/*
  Warnings:

  - You are about to drop the column `unitPrice` on the `PurchaseItem` table. All the data in the column will be lost.
  - Added the required column `unitCost` to the `PurchaseItem` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "PurchaseItem" DROP COLUMN "unitPrice",
ADD COLUMN     "unitCost" DECIMAL(10,2) NOT NULL;
