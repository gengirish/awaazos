-- CreateTable
CREATE TABLE "affiliate_payout_details" (
    "affiliateId" TEXT NOT NULL,
    "method" VARCHAR(4),
    "accountEnc" TEXT,
    "accountMasked" VARCHAR(80),
    "holderName" VARCHAR(100),
    "ifsc" VARCHAR(11),
    "accountChangedAt" TIMESTAMP(3),
    "accountRemovedAt" TIMESTAMP(3),
    "panEnc" TEXT,
    "panLast4" VARCHAR(4),
    "panName" VARCHAR(100),
    "gstin" VARCHAR(15),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "affiliate_payout_details_pkey" PRIMARY KEY ("affiliateId")
);

-- CreateTable
CREATE TABLE "affiliate_payout_details_reveals" (
    "id" TEXT NOT NULL,
    "affiliateId" TEXT NOT NULL,
    "revealedById" TEXT NOT NULL,
    "revealedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "affiliate_payout_details_reveals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "affiliate_payout_details_reveals_affiliateId_revealedAt_idx" ON "affiliate_payout_details_reveals"("affiliateId", "revealedAt");

-- AddForeignKey
ALTER TABLE "affiliate_payout_details" ADD CONSTRAINT "affiliate_payout_details_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "affiliate_payout_details_reveals" ADD CONSTRAINT "affiliate_payout_details_reveals_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
