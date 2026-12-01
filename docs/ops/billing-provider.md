# Switching the checkout provider (BILLING_PROVIDER)

One setting decides whether a build can take money, and which provider takes it.
It exists because the Play submission kept waiting on a commercial decision: the
app sells a contact unlock and a ₹17.70 setup fee, Google Play requires its own
billing for digital content, and which route to take is the client's. That
decision must not decide which binary we can build, so it is a setting.

| `BILLING_PROVIDER` | Can charge | What a member sees                                                         |
| ------------------ | ---------- | -------------------------------------------------------------------------- |
| `RAZORPAY`         | Yes        | Checkout as it is today: the Razorpay sheet, with `RAZORPAY_KEY_ID` set    |
| `NONE`             | Never      | No checkout anywhere; the pricing and unlock buttons cannot start a charge |
| `PLAY`             | Never, yet | The same refusal: Play Billing purchase verification is not implemented    |

`RAZORPAY` is the default in `env.ts`, and `render.yaml` declares it with its
value, so every existing deployment keeps the behaviour it has today.

## 1. What each build does

- **`RAZORPAY`** — `RazorpayPaymentGateway`, unchanged: orders are created here,
  the webhook is verified with `RAZORPAY_WEBHOOK_SECRET`, and a missing key pair
  or webhook secret is reported as a deployment gap (see below). This is the only
  provider that can take money.
- **`NONE`** — a free-directory build. Nothing can be charged; every attempt to
  start checkout fails closed with a `503` from the order endpoints, and the
  failure is recorded on the payment row like any other gateway error. Useful for
  a store submission whose model does not sell anything inside the app.
- **`PLAY`** — the seam for Google Play Billing, not a working checkout. A Play
  purchase is started by Google's own sheet and confirmed by verifying the
  purchase token against the Play Developer API; that verification does not exist
  yet, so this provider refuses rather than granting an unlock on a token it
  cannot prove. Selecting it gives a build that boots and reports honestly.

The implementation is `apps/api/src/payments/billing-provider.ts`; the interface
it implements is `PaymentGateway` in `payment.gateway.ts`. Nothing outside those
files names a vendor.

## 2. Set it

On Render, service `matrimony-api` → Environment:

- `BILLING_PROVIDER` — `RAZORPAY`, `NONE` or `PLAY`.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` — still
  required for `RAZORPAY`, and harmless (unread) in the other two.

The value is read once at boot, like every other setting, so a change in the
dashboard needs a redeploy. `render.yaml` carries `BILLING_PROVIDER: RAZORPAY`;
a Blueprint sync will therefore reset a dashboard override back to `RAZORPAY`, so
change the file as well if the build is meant to ship without checkout.

## 3. Read the report

`GET /health/ready` answers this at `checks.payments`, alongside
`checks.paymentWebhooks` and a `checkout` object naming the provider:

| State  | Meaning                                                                    |
| ------ | -------------------------------------------------------------------------- |
| `up`   | This build can start a charge (and, separately, confirm one)               |
| `down` | `RAZORPAY` with the credential missing — a deployment gap somebody can fix |
| `off`  | This build does not sell at all: `BILLING_PROVIDER` is `NONE` or `PLAY`    |

The boot line says the same thing in words, so a old deploy can be identified
from its log:

```
Providers configured: identity verification, sms, push. Awaiting credentials: email.
Checkout switched off (BILLING_PROVIDER=NONE): Checkout is switched off in this build (BILLING_PROVIDER=NONE).
```

Payments never appear under "awaiting credentials" in those builds: there is no
key to go and get, and the console's System status page shows the same
"Switched off" state. `off` is not an alert — `docs/ops/alerting.md` lists the
checks that page somebody, and none of the provider checks are among them — and
it does not make the API unready, because a build that does not sell still serves
everything else.

## 4. What still has to happen for Play Billing

`PLAY` is where the work starts, not where it ends. To make it charge:

1. Create the in-app products in Play Console (the setup fee and the unlock),
   which needs the Play Console ownership in A6.
2. Add the client-side Play Billing library and its purchase flow, replacing the
   Razorpay sheet on those two screens.
3. Implement server-side verification: a purchase token checked against the Play
   Developer API with a service account, writing the same `Payment` and
   `ContactUnlock` rows the webhook writes today, with the same amount snapshot
   check.
4. Decide what happens to unlocks bought through Razorpay before the switch.

Until those exist, selecting `PLAY` yields a build that cannot sell anything —
which is a legitimate way to submit (a free directory) and a broken one if the
listing claims otherwise.
