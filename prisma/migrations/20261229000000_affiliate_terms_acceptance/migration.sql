-- CreateTable
CREATE TABLE "affiliate_terms_acceptances" (
    "id" TEXT NOT NULL,
    "affiliateId" TEXT NOT NULL,
    "version" VARCHAR(20) NOT NULL,
    "userId" TEXT NOT NULL,
    "shareBps" INTEGER NOT NULL,
    "shareMonths" INTEGER,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "emailedAt" TIMESTAMP(3),

    CONSTRAINT "affiliate_terms_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "affiliate_terms_acceptances_affiliateId_version_key" ON "affiliate_terms_acceptances"("affiliateId", "version");

-- AddForeignKey
ALTER TABLE "affiliate_terms_acceptances" ADD CONSTRAINT "affiliate_terms_acceptances_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "affiliates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
