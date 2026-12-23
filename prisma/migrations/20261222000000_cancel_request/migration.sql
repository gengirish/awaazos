-- Phase 3 of buyer cancel: the buyer asks the store to cancel an accepted order (lib/cancel-request.ts).
ALTER TABLE "transactions" ADD COLUMN "cancelRequestedAt" TIMESTAMP(3);
ALTER TABLE "transactions" ADD COLUMN "cancelRequestReason" TEXT;
ALTER TABLE "transactions" ADD COLUMN "cancelRequestNote" VARCHAR(200);
ALTER TABLE "transactions" ADD COLUMN "cancelRequestKeptAt" TIMESTAMP(3);
