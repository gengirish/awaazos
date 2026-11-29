-- CreateTable
-- Owner-granted, time-limited, read-only support access (docs/SUPPORT_VIEW_PLAN.md).
CREATE TABLE "support_access_grants" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "grantedByUserId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_access_logs" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "adminUserId" TEXT NOT NULL,
    "view" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "support_access_grants_vendorId_endsAt_idx" ON "support_access_grants"("vendorId", "endsAt");

-- CreateIndex
CREATE INDEX "support_access_logs_vendorId_createdAt_idx" ON "support_access_logs"("vendorId", "createdAt");

-- CreateIndex
CREATE INDEX "support_access_logs_grantId_idx" ON "support_access_logs"("grantId");

-- AddForeignKey
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_access_logs" ADD CONSTRAINT "support_access_logs_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "support_access_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
