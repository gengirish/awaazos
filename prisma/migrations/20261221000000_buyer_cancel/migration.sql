-- Buyer cancels an order before the seller accepts it (lib/buyer-cancel.ts).
ALTER TABLE "Transaction" ADD COLUMN "cancelledBy" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "cancelNote" VARCHAR(200);
