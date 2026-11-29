-- The per-source SMS budget counts the rows one address hash asked for inside a
-- window, on every `/auth/otp/request`. That count is only useful if it is cheap:
-- without an index the database scans every code ever minted before it can decide
-- whether to refuse, which makes the cheapest possible answer ("no more codes for
-- this caller") the most expensive query on the endpoint.
--
-- Nullable, because a request that arrived without a source address has nothing
-- to count; Postgres indexes the non-null rows and skips the rest.
CREATE INDEX "OtpRequest_requestIpHash_createdAt_idx" ON "OtpRequest"("requestIpHash", "createdAt");
