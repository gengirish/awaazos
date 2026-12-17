-- Partners sign in to /partner (lib/affiliate.ts rule 10): the linked account and
-- the one live sign-in link. All nullable, no backfill: every existing partner starts
-- with no login until an admin makes them a link.
ALTER TABLE "affiliates" ADD COLUMN "userId" TEXT,
ADD COLUMN "userLinkedAt" TIMESTAMP(3),
ADD COLUMN "loginTokenHash" TEXT,
ADD COLUMN "loginTokenExp" TIMESTAMP(3);

CREATE UNIQUE INDEX "affiliates_userId_key" ON "affiliates"("userId");

CREATE UNIQUE INDEX "affiliates_loginTokenHash_key" ON "affiliates"("loginTokenHash");

ALTER TABLE "affiliates" ADD CONSTRAINT "affiliates_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
