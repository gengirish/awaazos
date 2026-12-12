-- One transfer reference (UTR) per partner: a payout recorded twice by a double
-- submit is refused (lib/affiliate.ts rule 8). The app stores references
-- uppercase and checks case-insensitively first; this index backs it up.
--
-- Fails if a partner already has two payouts with the same reference. Check first:
--   SELECT "affiliateId", reference, count(*) FROM affiliate_payouts
--   GROUP BY 1, 2 HAVING count(*) > 1;
CREATE UNIQUE INDEX "affiliate_payouts_affiliateId_reference_key" ON "affiliate_payouts"("affiliateId", "reference");
