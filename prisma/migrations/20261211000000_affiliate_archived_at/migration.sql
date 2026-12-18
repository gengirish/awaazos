-- Partners can be archived instead of deleted (lib/affiliate.ts rule 9).
-- Nullable, no default, no backfill: every existing partner stays on the list.
ALTER TABLE "affiliates" ADD COLUMN "archivedAt" TIMESTAMP(3);
