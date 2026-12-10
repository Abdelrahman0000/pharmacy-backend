-- CreateEnum
CREATE TYPE "StockRequestType" AS ENUM ('STOCK_IN', 'STOCK_OUT');

-- CreateEnum
CREATE TYPE "StockRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "StockRequest" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "type" "StockRequestType" NOT NULL,
    "status" "StockRequestStatus" NOT NULL DEFAULT 'PENDING',
    "quantity" INTEGER NOT NULL,
    "batchId" INTEGER,
    "productId" INTEGER,
    "batchNumber" TEXT,
    "expiryDate" TIMESTAMP(3),
    "requestedById" INTEGER NOT NULL,
    "processedById" INTEGER,
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "StockRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockRequest_branchId_status_idx" ON "StockRequest"("branchId", "status");

-- CreateIndex
CREATE INDEX "StockRequest_requestedById_idx" ON "StockRequest"("requestedById");

-- CreateIndex
CREATE INDEX "StockRequest_processedById_idx" ON "StockRequest"("processedById");

-- CreateIndex
CREATE INDEX "StockRequest_batchId_idx" ON "StockRequest"("batchId");

-- CreateIndex
CREATE INDEX "StockRequest_productId_idx" ON "StockRequest"("productId");

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_processedById_fkey" FOREIGN KEY ("processedById") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
