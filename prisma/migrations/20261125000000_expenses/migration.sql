-- AlterTable
ALTER TABLE "vendor_settings" ADD COLUMN     "costMethod" VARCHAR(10) NOT NULL DEFAULT 'AUTO';

-- CreateTable
CREATE TABLE "expenses" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "category" VARCHAR(20) NOT NULL,
    "spentOn" DATE NOT NULL,
    "note" VARCHAR(120),
    "dropId" TEXT,
    "repeatsMonthly" BOOLEAN NOT NULL DEFAULT false,
    "endedOn" DATE,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expenses_vendorId_spentOn_idx" ON "expenses"("vendorId", "spentOn");

-- CreateIndex
CREATE INDEX "expenses_dropId_idx" ON "expenses"("dropId");

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_dropId_fkey" FOREIGN KEY ("dropId") REFERENCES "drops"("id") ON DELETE SET NULL ON UPDATE CASCADE;
