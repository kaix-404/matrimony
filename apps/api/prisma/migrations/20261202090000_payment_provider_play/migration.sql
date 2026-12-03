-- Play Billing settles a purchase by verifying a token with the Play Developer
-- API rather than by a Razorpay order, and a payment row has to say which
-- provider took the money so the two are distinguishable in support and
-- reconciliation. PostgreSQL cannot drop an enum value, so this is not
-- reversible; the counter-migration would be a no-op like the other enum
-- additions in this history.
ALTER TYPE "PaymentProvider" ADD VALUE IF NOT EXISTS 'PLAY';
