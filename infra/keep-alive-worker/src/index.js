/**
 * Cloudflare Worker: keeps the free Render API awake during the Play review
 * window only (A10 in docs/client/launch-checklist-2026-11-30.md).
 *
 * Replaces the GitHub Actions cron, which GitHub can delay or skip for hours,
 * and the always-on 10-minute pings, which used almost all of the workspace's
 * 750 free Render instance hours in a month. This Worker runs on Cloudflare's
 * cron trigger and skips every ping unless KEEP_ALIVE_UNTIL is in the future,
 * so the Render hours are spent only while a review is open.
 */

export default {
  async scheduled(_controller, env) {
    const until = Date.parse(env.KEEP_ALIVE_UNTIL ?? '');
    if (!Number.isFinite(until) || Date.now() >= until) {
      console.log('keep-alive window is closed; skipping ping');
      return;
    }

    let response;
    try {
      response = await fetch(env.KEEP_ALIVE_URL, {
        headers: { 'user-agent': 'networth-matrimony-keep-alive' },
      });
    } catch (error) {
      console.warn(`keep-alive ping failed: ${error instanceof Error ? error.message : error}`);
      return;
    }

    if (!response.ok) {
      console.warn(`keep-alive ping to ${env.KEEP_ALIVE_URL} answered HTTP ${response.status}`);
    }
  },
};
