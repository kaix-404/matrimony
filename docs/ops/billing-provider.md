# Switching the checkout provider (BILLING_PROVIDER)

One setting decides whether a build can take money, and which provider takes it.
It exists because the Play submission kept waiting on a commercial decision: the
app sells a contact unlock and a ₹17.70 setup fee, Google Play requires its own
billing for digital content, and which route to take is the client's. That
decision must not decide which binary we can build, so it is a setting.

| `BILLING_PROVIDER` | Can charge                   | What a member sees                                                         |
| ------------------ | ---------------------------- | -------------------------------------------------------------------------- |
| `RAZORPAY`         | Yes                          | Checkout as it is today: the Razorpay sheet, with `RAZORPAY_KEY_ID` set    |
| `NONE`             | Never                        | No checkout anywhere; the pricing and unlock buttons cannot start a charge |
| `PLAY`             | Yes, once its products exist | Google's own sheet, with the purchase confirmed here by token              |

`RAZORPAY` is the default in `env.ts`, and `render.yaml` declares it with its
value, so every existing deployment keeps the behaviour it has today.

**Decided on 3 December 2026: `RAZORPAY`.** Nothing changes in the deployment,
and the question is closed. What it settles is where the unlock and the setup fee
can be sold: not inside a build downloaded from Google Play, which requires its
own billing for digital content, so those payments have to happen outside it — the
web build, a sideloaded app, or a Play listing that sells nothing. `PLAY` stays
built and reachable behind the same setting if the decision is ever revisited.

## 1. What each build does

- **`RAZORPAY`** — `RazorpayPaymentGateway`, unchanged: orders are created here,
  the webhook is verified with `RAZORPAY_WEBHOOK_SECRET`, and a missing key pair
  or webhook secret is reported as a deployment gap (see below). The app hosts
  that checkout in a WebView, or in the page itself on the web build.
- **`NONE`** — a free-directory build. Nothing can be charged; every attempt to
  start checkout fails closed with a `503` from the order endpoints, and the
  failure is recorded on the payment row like any other gateway error. Useful for
  a store submission whose model does not sell anything inside the app.
- **`PLAY`** — Google Play Billing. The app opens Google's own sheet for the
  product the order named (`apps/mobile/src/lib/play-billing.ts`) and sends the
  purchase token to `POST /payments/play/verify`, which reads it back from the Play
  Developer API, checks the product and the amount against the order's snapshot,
  settles the payment through the same path a Razorpay capture uses, and
  acknowledges the purchase so Play does not refund it. Nothing is granted on the
  app's word: a token is a string, and the read is what makes it money.

The implementation is `apps/api/src/payments/billing-provider.ts`; the interface
it implements is `PaymentGateway` in `payment.gateway.ts`, and the Play token read
is `play.purchases.ts`. Nothing outside those files names a vendor.

## 2. Set it

On Render, service `matrimony-api-2bmy` → Environment:

- `BILLING_PROVIDER` — `RAZORPAY`, `NONE` or `PLAY`.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` — still
  required for `RAZORPAY`, and harmless (unread) in the other two.
- `PLAY_PACKAGE_NAME` and `PLAY_SERVICE_ACCOUNT_JSON` — required for `PLAY`. The
  service account needs the Android Publisher API enabled, and its JSON goes in as
  one line, the way the FCM credential does.
- `PLAY_PRODUCT_SETUP_FEE`, and `PLAY_PRODUCT_UNLOCK_BELOW_2CR`,
  `PLAY_PRODUCT_UNLOCK_TWO_CR_TO_FIVE_CR`, `PLAY_PRODUCT_UNLOCK_FIVE_CR_TO_TEN_CR`,
  `PLAY_PRODUCT_UNLOCK_ABOVE_10CR` — the in-app product ids, one per thing sold.
  Play prices a product rather than an order, so each net-worth band is its own
  product; a band with no id is refused rather than charged at another band's
  price.

The value is read once at boot, like every other setting, so a change in the
dashboard needs a redeploy. `render.yaml` carries `BILLING_PROVIDER: RAZORPAY`;
a Blueprint sync will therefore reset a dashboard override back to `RAZORPAY`, so
change the file as well if the build is meant to ship without checkout.

## 3. Read the report

`GET /health/ready` answers this at `checks.payments`, alongside
`checks.paymentWebhooks` and a `checkout` object naming the provider:

| State  | Meaning                                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------- |
| `up`   | This build can start a charge (and, separately, confirm one)                                                                |
| `down` | `RAZORPAY` with the key pair missing, or `PLAY` with no service account or package name — a deployment gap somebody can fix |
| `off`  | This build does not sell at all: `BILLING_PROVIDER` is `NONE`                                                               |

The boot line says the same thing in words, so an old deploy can be identified
from its log:

```
Providers configured: identity verification, sms, push. Awaiting credentials: email (template id).
Checkout switched off (BILLING_PROVIDER=NONE): Nothing can be paid for in this build.
```

The email entry names which of its two values is missing — `(template id)` or
`(authkey)` — so the line does not send a reader looking for the one that is
already set. `/health/ready` reports the same pair as `checks.email` and
`checks.emailTemplate`.

Payments never appear under "awaiting credentials" in those builds: there is no
key to go and get, and the console's System status page shows the same
"Switched off" state. `off` is not an alert — `docs/ops/alerting.md` lists the
checks that page somebody, and none of the provider checks are among them — and
it does not make the API unready, because a build that does not sell still serves
everything else.

## 4. What still has to happen for Play Billing

Both halves are written. The app opens Google's sheet for the product the order
named, and the token it gets back is verified against the Play Developer API,
compared with the snapshot the order took, settled through the same guarded
transition as a Razorpay capture, and acknowledged so Play does not take it back
after three days. What is left is configuration, one real purchase, and the
commercial question:

1. Create the in-app products in Play Console — the setup fee and one per
   net-worth band — and put their ids in the `PLAY_PRODUCT_*` settings. This needs
   the Play Console ownership in A6.
2. Price those products at the GST-inclusive totals the API quotes (₹17.70 for the
   setup fee). Verification compares Play's price with the order snapshot, so a
   product priced differently is refused rather than granted at the wrong amount.
3. Build with the Play Billing module in it. `expo-iap` ships native code, so a
   `PLAY` build needs an EAS or `expo run:android` build; Expo Go has no Play
   Billing and the checkout screen says so instead of opening a dead sheet.
4. Deploy with the service account in place, and run one real purchase through
   `/payments/play/verify` before a listing promises anything.
5. Decide what happens to unlocks bought through Razorpay before the switch.

Until 1 and 3 exist a `PLAY` build still cannot complete a sale — there is nothing
in Play to buy, and an Expo Go session cannot reach the billing library at all.
What changed is that neither the API nor the app refuses a purchase on principle
any more.
