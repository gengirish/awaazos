-- CreateTable
CREATE TABLE "self_serve_demos" (
    "vendorId" TEXT NOT NULL,
    "creatorTokenHash" CHAR(64) NOT NULL,
    "category" VARCHAR(20) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "self_serve_demos_pkey" PRIMARY KEY ("vendorId")
);

-- CreateIndex
CREATE UNIQUE INDEX "self_serve_demos_creatorTokenHash_key" ON "self_serve_demos"("creatorTokenHash");

-- AddForeignKey
ALTER TABLE "self_serve_demos" ADD CONSTRAINT "self_serve_demos_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
