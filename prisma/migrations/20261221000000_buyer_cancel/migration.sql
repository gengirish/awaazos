-- Buyer cancels an order before the seller accepts it (lib/buyer-cancel.ts).
ALTER TABLE "transactions" ADD COLUMN "cancelledBy" TEXT;
ALTER TABLE "transactions" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "transactions" ADD COLUMN "cancelNote" VARCHAR(200);
