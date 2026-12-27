# Keeping the API awake for Play review

The API runs on a free Render instance, which sleeps after 15 idle minutes. A
store reviewer's first request then waits 30 to 60 seconds to wake it, which can
read as a hung app. On 26 December 2026 the client chose keep-alive pings over a
paid instance (A10 in `docs/client/launch-checklist-2026-11-30.md`).

The first attempt was a GitHub Actions cron every 10 minutes. It was replaced on
26 December 2026 because GitHub can delay or skip scheduled runs for hours, and
pings every 10 minutes all month use about 744 of the workspace's 750 free Render
instance hours. The replacement is a Cloudflare Worker cron trigger, active only
for a set review window.

## What pings

`infra/keep-alive-worker/` is a Cloudflare Worker with a Cron Trigger that runs
every 10 minutes, comfortably inside Render's 15-minute idle timeout. It calls
`GET https://matrimony-api-2bmy.onrender.com/api/v1/health/ready`, the same
public endpoint as Render's health check. It needs no secret except the review
end date, and it checks nothing else.

The Worker skips every ping unless `KEEP_ALIVE_UNTIL` is set to a future
ISO-8601 date. That makes the review window explicit and stops the pings by
itself when the window ends. A missing or past date is not an error: the Worker
logs that the window is closed and exits.

## Setup

This uses the client's Cloudflare account, the same one that holds the R2
bucket. From `infra/keep-alive-worker/`:

```bash
npx wrangler login
npx wrangler deploy
npx wrangler secret put KEEP_ALIVE_UNTIL
```

Give it a date such as `2027-01-10T00:00:00Z`, a little after the expected
review window. To extend a review, run `wrangler secret put KEEP_ALIVE_UNTIL` again with a
later date; no redeploy is needed. To warm the API by hand before submitting, run
`curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health/ready`.

## What it costs

- **Money:** nothing. Cloudflare's free plan allows 100,000 Worker requests a
  day; 144 cron runs a day is a tiny fraction of that. Render stays on the free
  plan.
- **Render hours:** only the hours inside the review window. A one-week review is
  about 168 instance hours, against 744 for a ping that runs all month. Keep
  `KEEP_ALIVE_UNTIL` to about four weeks at most, because the free workspace has
  750 shared instance hours a month and another free web service would share
  them. If the review runs longer, check the usage in the Render dashboard.
- **Outside the window:** the service sleeps and the first request waits 30 to
  60 seconds. That is the accepted trade for spending fewer hours.

## Turn it off after the review

- Let `KEEP_ALIVE_UNTIL` pass, set it to a past date, or delete the Worker with
  `npx wrangler delete`.
- The API returns to sleeping when idle. Nothing else in the app changes.
- The demo profiles stay on until `SEED_DEMO_PROFILES` returns to `remove`
  (`docs/ops/demo-profiles.md`); that needs a Render deploy, which the build
  minutes block until they reset or the plan changes.
