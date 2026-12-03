-- Renamed from 20261105120000_razorpay_money_gaps when main was merged in (2026-12-03), so it
-- sorts after the migrations main applied since. IF NOT EXISTS keeps it safe on a database
-- that ran the earlier name.
-- AlterTable
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "paymentIssue" TEXT,
ADD COLUMN IF NOT EXISTS "paymentIssueAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "paymentIssuePaymentId" TEXT,
ADD COLUMN IF NOT EXISTS "razorpayRefundId" TEXT;
