-- AlterTable
-- `sentAt` is set once a provider accepts the code, so "codes minted" and
-- "messages paid for" stop being the same number. Existing rows stay NULL: the
-- column records something that was never recorded before, and backfilling a
-- guess would make the daily send count describe a delivery nobody observed.
ALTER TABLE "OtpRequest" ADD COLUMN "sentAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "OtpRequest_createdAt_idx" ON "OtpRequest"("createdAt");

-- CreateIndex
CREATE INDEX "OtpRequest_sentAt_idx" ON "OtpRequest"("sentAt");
