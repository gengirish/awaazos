-- Connect Cashfree (docs/CASHFREE_CONNECT_PLAN.md): additive only.

-- AlterTable
ALTER TABLE "vendor_settings" ADD COLUMN     "cashfreeAccessTokenEnc" TEXT,
ADD COLUMN     "cashfreeMerchantId" TEXT,
ADD COLUMN     "cashfreeMode" VARCHAR(10),
ADD COLUMN     "cashfreeRefreshExpiresAt" TIMESTAMP(3),
ADD COLUMN     "cashfreeRefreshTokenEnc" TEXT,
ADD COLUMN     "cashfreeTokenExpiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "cashfreeOrderId" TEXT,
ADD COLUMN     "cashfreePaymentId" TEXT,
ADD COLUMN     "cashfreeRefundId" TEXT;

-- CreateIndex
CREATE INDEX "vendor_settings_cashfreeMerchantId_idx" ON "vendor_settings"("cashfreeMerchantId");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_cashfreeOrderId_key" ON "transactions"("cashfreeOrderId");
