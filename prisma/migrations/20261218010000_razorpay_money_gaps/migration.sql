-- Renamed from 20261105120000_razorpay_money_gaps (2026-12-03), then from 20261203000000_razorpay_money_gaps
-- (2026-12-10, which clashed with 20261203000000_vendor_upi_qr), then from 20261210000000_razorpay_money_gaps
-- (2026-12-18), each time so it sorts after the migrations main applied since. IF NOT EXISTS keeps it safe on a database that ran an earlier name.
-- AlterTable
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "paymentIssue" TEXT,
ADD COLUMN IF NOT EXISTS "paymentIssueAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "paymentIssuePaymentId" TEXT,
ADD COLUMN IF NOT EXISTS "razorpayRefundId" TEXT;
