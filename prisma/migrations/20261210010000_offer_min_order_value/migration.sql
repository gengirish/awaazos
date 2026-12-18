-- Minimum order value as a second offer trigger (lib/offers.ts rule 7). 0 = no minimum.
ALTER TABLE "offers" ADD COLUMN "minOrderPaise" INTEGER NOT NULL DEFAULT 0;
