-- CreateEnum
CREATE TYPE "StoreDraftStatus" AS ENUM ('OPEN', 'COMMITTED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "StoreApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'USED');

-- AlterTable
ALTER TABLE "vendors" ADD COLUMN     "demoExpiresAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "mcp_api_keys" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyPrefix" VARCHAR(16) NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['demo_store:create']::TEXT[],
    "dailyDraftCap" INTEGER,
    "dailyStoreCap" INTEGER,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_drafts" (
    "id" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "channel" VARCHAR(12) NOT NULL,
    "status" "StoreDraftStatus" NOT NULL DEFAULT 'OPEN',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL,
    "previewNonce" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "committedVendorId" TEXT,
    "committedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_draft_revisions" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "note" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_draft_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_draft_images" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "blobUrl" TEXT NOT NULL,
    "mime" VARCHAR(20) NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_draft_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_draft_approvals" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "apiKeyId" TEXT,
    "status" "StoreApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestExpiresAt" TIMESTAMP(3) NOT NULL,
    "reviewerUserId" TEXT,
    "channel" VARCHAR(12),
    "approvedAt" TIMESTAMP(3),
    "approvalExpiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_draft_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "demo_claim_verifications" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "claimantUserId" TEXT NOT NULL,
    "method" VARCHAR(20) NOT NULL,
    "codeHash" TEXT NOT NULL,
    "targetLast4" VARCHAR(4),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_claim_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_api_keys_keyHash_key" ON "mcp_api_keys"("keyHash");

-- CreateIndex
CREATE INDEX "mcp_api_keys_userId_idx" ON "mcp_api_keys"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "store_drafts_committedVendorId_key" ON "store_drafts"("committedVendorId");

-- CreateIndex
CREATE INDEX "store_drafts_ownerUserId_createdAt_idx" ON "store_drafts"("ownerUserId", "createdAt");

-- CreateIndex
CREATE INDEX "store_drafts_apiKeyId_createdAt_idx" ON "store_drafts"("apiKeyId", "createdAt");

-- CreateIndex
CREATE INDEX "store_drafts_expiresAt_idx" ON "store_drafts"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "store_draft_revisions_draftId_revision_key" ON "store_draft_revisions"("draftId", "revision");

-- CreateIndex
CREATE INDEX "store_draft_images_draftId_idx" ON "store_draft_images"("draftId");

-- CreateIndex
CREATE INDEX "store_draft_approvals_draftId_revision_idx" ON "store_draft_approvals"("draftId", "revision");

-- CreateIndex
CREATE INDEX "demo_claim_verifications_vendorId_createdAt_idx" ON "demo_claim_verifications"("vendorId", "createdAt");

-- CreateIndex
CREATE INDEX "demo_claim_verifications_claimantUserId_idx" ON "demo_claim_verifications"("claimantUserId");

-- AddForeignKey
ALTER TABLE "mcp_api_keys" ADD CONSTRAINT "mcp_api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_drafts" ADD CONSTRAINT "store_drafts_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_drafts" ADD CONSTRAINT "store_drafts_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "mcp_api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_draft_revisions" ADD CONSTRAINT "store_draft_revisions_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "store_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_draft_images" ADD CONSTRAINT "store_draft_images_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "store_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_draft_approvals" ADD CONSTRAINT "store_draft_approvals_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "store_drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_draft_approvals" ADD CONSTRAINT "store_draft_approvals_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "mcp_api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demo_claim_verifications" ADD CONSTRAINT "demo_claim_verifications_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

