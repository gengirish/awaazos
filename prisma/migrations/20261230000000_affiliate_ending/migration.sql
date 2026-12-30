-- CreateTable
CREATE TABLE "affiliate_endings" (
    "id" TEXT NOT NULL,
    "affiliateId" TEXT NOT NULL,
    "endedBy" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(500),
    "recordedById" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "earnedPaise" INTEGER NOT NULL,
    "heldPaise" INTEGER NOT NULL,
    "paidPaise" INTEGER NOT NULL,
    "payablePaise" INTEGER NOT NULL,
    "storeCount" INTEGER NOT NULL,
    "payingStores" INTEGER NOT NULL,
    "emailedAt" TIMESTAMP(3),

    CONSTRAINT "affiliate_endings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "affiliate_endings_affiliateId_key" ON "affiliate_endings"("affiliateId");

-- AddForeignKey
ALTER TABLE "affiliate_endings" ADD CONSTRAINT "affiliate_endings_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
