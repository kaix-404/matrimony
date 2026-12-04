import { adminFetch } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { currentAdmin, holdsPermission } from '@/lib/me';
import {
  duration,
  humanSeconds,
  pushState,
  retentionState,
  shortRevision,
  sweepPasses,
  sweepState,
  type AccountRetention,
  type PushBacklog,
  type ReconciliationStatus,
} from '@/lib/status-state';

/**
 * What this deployment is switched on for, in one screen.
 *
 * The question this answers is asked constantly and by people who are not
 * developers: "is email working?", "why does nothing get pushed?", "is the For You
 * tab live?". Every one of those was previously a code question — the answer lived
 * in environment variables nobody could read, and the only symptom was a 503 the
 * first time a member tried the feature.
 *
 * Behind `system:read`, which the API enforces: naming every missing credential is
 * a description of the deployment's infrastructure, and that is not something every
 * administrator needs. The check below only spares a role the page it cannot load.
 *
 * Read-only by design. Configuration is a deploy-time decision, and a console
 * button that flipped a provider on would be a way to break production without a
 * record of who did it or what changed. Turning something on stays a deployment.
 */
export const dynamic = 'force-dynamic';

export const metadata = { title: 'System status - Networth Matrimony Admin' };

interface HealthReport {
  status: 'ok' | 'degraded';
  /**
   * The commit the API is running, or null when it was not deployed from one.
   *
   * Optional because the admin deploys independently of the API: a page newer
   * than the report it reads has to render rather than show `undefined`. A
   * failed build leaves the previous artifact serving, so this is the only way
   * to tell from here which release actually took effect.
   */
  revision?: string | null;
  /** The sweeper's own state; absent on an API older than the field. */
  reconciliation?: ReconciliationStatus;
  /** The push queue's age, or null when the API could not read it. */
  pushBacklog?: PushBacklog | null;
  /** The clock watchdog's liveness; absent on an API older than the field. */
  clockGuard?: ClockGuard;
  /** The overdue erasure queue, or null when the API could not read it. */
  accountRetention?: AccountRetention | null;
  /** Today's verification-code attempts and sends; absent on an older API build. */
  otpBudget?: OtpBudgetDay | null;
  serverTime: string;
  uptimeSeconds: number;
  /**
   * `off` is a build that does not do this at all — BILLING_PROVIDER=NONE or
   * PLAY — which is not a deployment waiting for a credential.
   */
  checks: Record<string, 'up' | 'down' | 'off'>;
  checkout: { provider: 'RAZORPAY' | 'PLAY' | 'NONE'; disabledReason: string | null };
  flags: Record<string, string>;
}

/** The clock drift check as the API reports it. Mirrors the API's `ClockGuardReport`. */
interface ClockGuard {
  lastCheckedAt: string | null;
  observedDriftMs: number | null;
  stale: boolean;
}

/** One UTC day of SMS-budget activity. Mirrors the API's `OtpBudgetDay`. */
interface OtpBudgetDay {
  day: string;
  attempts: number;
  sends: number;
  undelivered: number;
}

/**
 * One row's wording for states that are not provider states.
 *
 * The table's default labels mean "the API holds this credential" and "this
 * build does not sell"; the Secure ID signature row is neither, so it words
 * all three itself rather than being mislabelled by them.
 */
interface StateText {
  badge: string;
  detail: string;
}

interface IntegrationRow {
  key: string;
  label: string;
  /** What a state means; omitted by a row that words all three itself. */
  consequence?: string;
  states?: Partial<Record<'up' | 'down' | 'off', StateText>>;
}

/** What each integration means for a member, so "down" is not a dead end. */
const INTEGRATIONS: IntegrationRow[] = [
  {
    key: 'identityVerification',
    label: 'Identity verification (Cashfree)',
    consequence: 'members cannot start an Aadhaar check, so nobody becomes discoverable',
  },
  {
    key: 'identityVerificationSignature',
    label: 'Identity verification signatures (Cashfree Secure ID)',
    states: {
      up: {
        badge: 'Signed',
        detail: 'every Secure ID call carries `x-cf-signature`',
      },
      off: {
        badge: 'Not signed',
        detail:
          "the dashboard's IPv4 whitelist is the second factor, which a host whose addresses change cannot rely on",
      },
      down: {
        badge: 'Key unusable',
        detail:
          'a key is set but cannot be read, so every call goes out unsigned and Public Key 2FA rejects it',
      },
    },
  },
  { key: 'sms', label: 'SMS (MSG91)', consequence: 'sign-in codes cannot be delivered' },
  {
    key: 'email',
    label: 'Email (MSG91)',
    consequence: 'an email address cannot be added or changed, and no email is sent',
  },
  {
    key: 'emailTemplate',
    label: 'Email template id (MSG91)',
    consequence:
      'the template id is not set, so no verification email is sent even once the authkey is in place - this row and the one above are never both waiting for a key',
  },
  {
    key: 'push',
    label: 'Push (Firebase)',
    consequence: 'notifications still appear in the app list, but nothing is pushed to a device',
  },
  {
    key: 'payments',
    label: 'Payments (Razorpay)',
    consequence: 'no member can pay the setup fee or buy a contact unlock',
  },
  {
    key: 'paymentWebhooks',
    label: 'Payment webhooks (Razorpay)',
    consequence:
      'a payment can be taken and its unlock never granted - reconcile by hand until the secret is set',
  },
];

const FLAGS: { key: string; label: string }[] = [
  { key: 'aiRecommendations', label: 'AI recommendations (For You tab)' },
];

export default async function StatusPage() {
  const session = await currentAdmin();
  if (!holdsPermission(session, 'system:read')) {
    return (
      <>
        <h1>System status</h1>
        <div className="card">
          <p className="notice">
            This page reports which integrations and feature flags the deployment is configured for,
            which needs the <code>system:read</code> permission. Ask a Super Admin if you need it.
          </p>
        </div>
      </>
    );
  }

  let report: HealthReport | null = null;
  let error: string | null = null;
  try {
    // The permission-checked mirror of `/health/ready`. The public route stays
    // public for the deploy check and the smoke test; this one is the API's
    // decision about who may read the report.
    report = await adminFetch<HealthReport>('/admin/system/health');
  } catch (caught) {
    error = describeError(caught);
  }

  return (
    <>
      <h1>System status</h1>
      <p className="lede">
        Which integrations this deployment is configured for, read from the API it is running.
        Configuration is a deployment decision, so this page only reports it.
      </p>

      {error !== null ? <div className="error">{error}</div> : null}

      {report === null ? (
        <div className="card">
          <p className="notice">
            The API did not answer readiness. If the service is still waking up, reload in a moment;
            the repository&apos;s smoke test checks the same route.
          </p>
        </div>
      ) : (
        <>
          <div className="card">
            <h2>Integrations</h2>
            <p className="notice">
              &quot;Configured&quot; means the API holds the credentials for that provider. It does
              not prove a send has ever been delivered, which only a real transaction shows. The
              signature row is a deployment choice rather than a credential: it reports whether
              Secure ID calls are signed with the 2FA key, not whether the account exists.
            </p>
            <table>
              <thead>
                <tr>
                  <th>Integration</th>
                  <th>State</th>
                  <th>What it means</th>
                </tr>
              </thead>
              <tbody>
                {INTEGRATIONS.map((integration) => {
                  const state = report?.checks[integration.key];
                  const on = state === 'up';
                  // A build that does not sell is neither configured nor
                  // waiting for a key, and telling an operator the latter sends
                  // them to the dashboard for a value that does not exist.
                  const off = state === 'off';
                  // A row that words its own states is not a provider: none of
                  // the labels below is true of it, so they are not applied.
                  const wording = state ? integration.states?.[state] : undefined;
                  const badge =
                    wording?.badge ??
                    (on ? 'Configured' : off ? 'Switched off' : 'Awaiting credentials');
                  const detail =
                    wording?.detail ??
                    (on
                      ? '-'
                      : off
                        ? `not sold in this build (BILLING_PROVIDER=${report?.checkout.provider ?? '?'})`
                        : (integration.consequence ?? ''));
                  return (
                    <tr key={integration.key}>
                      <td>{integration.label}</td>
                      <td>
                        <span className={`pill ${on ? 'done' : 'wip'}`}>{badge}</span>
                      </td>
                      <td>{detail}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h2>Feature flags</h2>
            <table>
              <thead>
                <tr>
                  <th>Flag</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                {FLAGS.map((flag) => (
                  <tr key={flag.key}>
                    <td>{flag.label}</td>
                    <td className="mono">{report?.flags[flag.key] ?? 'unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="notice">
              A flag is declared in the deployment blueprint; changing it is a redeploy, not a
              switch here.
            </p>
          </div>

          <div className="card">
            <h2>Verification codes (SMS budget)</h2>
            <p className="notice">
              Every code request spends one slot of a number&apos;s or a source&apos;s allowance,
              whether or not a message was delivered, so these are the numbers the caps are sized
              against. Both are today in UTC. A refusal appears here as a structured{' '}
              <code>[otp-budget]</code> line in the API log rather than as a count.
            </p>
            {report.otpBudget === undefined ? (
              <p className="notice">This API build does not report its SMS budget yet.</p>
            ) : report.otpBudget === null ? (
              <p className="notice">
                The API could not count today&apos;s codes, so there is nothing to report here.
              </p>
            ) : (
              <dl className="meta">
                <dt>Day (UTC)</dt>
                <dd className="mono">{report.otpBudget.day}</dd>
                <dt>Codes minted (attempts)</dt>
                <dd>{report.otpBudget.attempts}</dd>
                <dt>Accepted by the provider</dt>
                <dd>{report.otpBudget.sends}</dd>
                <dt>Minted but not delivered</dt>
                <dd>{report.otpBudget.undelivered}</dd>
              </dl>
            )}
          </div>

          <div className="card">
            <h2>Service</h2>
            <dl className="meta">
              <dt>Release</dt>
              <dd
                className="mono"
                title={typeof report.revision === 'string' ? report.revision : undefined}
              >
                {shortRevision(report.revision)}
              </dd>
              <dt>Readiness</dt>
              <dd>
                <span className={`pill ${report.status === 'ok' ? 'done' : 'wip'}`}>
                  {report.status}
                </span>
              </dd>
              <dt>Database</dt>
              <dd>{report.checks.database === 'up' ? 'Reachable' : 'Unreachable'}</dd>
              <dt>Server clock</dt>
              <dd>
                {report.checks.clock === 'up' ? 'Stable' : 'Jumped - expiry cannot be trusted'}
              </dd>
              <dt>Clock checked</dt>
              <dd>
                {report.clockGuard === undefined
                  ? 'Not reported by this API build'
                  : report.clockGuard.lastCheckedAt === null
                    ? 'Not yet'
                    : formatDateTime(report.clockGuard.lastCheckedAt)}
              </dd>
              <dt>Server time</dt>
              <dd>{formatDateTime(report.serverTime)}</dd>
              <dt>Running for</dt>
              <dd>{humanSeconds(report.uptimeSeconds)}</dd>
            </dl>
            {report.clockGuard?.stale ? (
              <p className="notice">
                The drift check has not run for longer than two intervals, so &quot;Stable&quot; is
                its last verdict rather than a current one. Restarting the API re-arms it; unlock
                expiry is priced against this clock.
              </p>
            ) : null}
          </div>

          <div className="card">
            <h2>Reconciliation sweep</h2>
            <p className="notice">
              The sweep repairs payments and identity checks whose webhook never arrived. Its
              failure mode is silence, so it reports what it last did here rather than only in the
              log.
            </p>
            {report.reconciliation === undefined ? (
              <p className="notice">This API build does not report its sweep yet.</p>
            ) : (
              <>
                <dl className="meta">
                  <dt>State</dt>
                  <dd>
                    <span className={`pill ${sweepState(report.reconciliation).tone}`}>
                      {sweepState(report.reconciliation).label}
                    </span>
                  </dd>
                  <dt>Last run</dt>
                  <dd>{formatDateTime(report.reconciliation.lastRun?.finishedAt)}</dd>
                  <dt>Took</dt>
                  <dd>
                    {report.reconciliation.lastRun === null
                      ? '-'
                      : duration(report.reconciliation.lastRun.durationMs)}
                  </dd>
                  <dt>Runs since start</dt>
                  <dd>{report.reconciliation.runs}</dd>
                  <dt>Consecutive failures</dt>
                  <dd>{report.reconciliation.consecutiveFailures}</dd>
                  <dt>Last error</dt>
                  <dd>{report.reconciliation.lastError ?? '-'}</dd>
                </dl>

                {report.reconciliation.stale ? (
                  <p className="notice">
                    No sweep for longer than one interval: the timer that starts it has probably
                    stopped, and restarting the API re-arms it.
                  </p>
                ) : null}

                {report.reconciliation.lastRun === null ? (
                  <p className="notice">No sweep has finished since this instance started.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Pass</th>
                        <th>Checked</th>
                        <th>Outcome</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sweepPasses(report.reconciliation.lastRun).map((pass) => (
                        <tr key={pass.label}>
                          <td>{pass.label}</td>
                          <td>{pass.checked}</td>
                          <td>{pass.outcome}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </div>

          <div className="card">
            <h2>Push delivery</h2>
            <p className="notice">
              A push is written to the queue and delivered by a timer, so a dispatcher that has
              stopped leaves rows nobody notices: the member still has the in-app entry and no
              request fails.
            </p>
            {report.pushBacklog === undefined ? (
              <p className="notice">This API build does not report its push queue yet.</p>
            ) : report.pushBacklog === null ? (
              <p className="notice">
                The API could not read the push queue, so there is nothing to report here.
              </p>
            ) : (
              <>
                <dl className="meta">
                  <dt>State</dt>
                  <dd>
                    <span
                      className={`pill ${pushState(report.pushBacklog, report.checks.push === 'up').tone}`}
                    >
                      {pushState(report.pushBacklog, report.checks.push === 'up').label}
                    </span>
                  </dd>
                  <dt>Waiting</dt>
                  <dd>{report.pushBacklog.due}</dd>
                  <dt>Abandoned mid-send</dt>
                  <dd>{report.pushBacklog.abandoned}</dd>
                  <dt>Oldest waiting</dt>
                  <dd>
                    {report.pushBacklog.oldestAt === null
                      ? '-'
                      : `${formatDateTime(report.pushBacklog.oldestAt)} (${humanSeconds(
                          report.pushBacklog.oldestAgeSeconds ?? 0,
                        )})`}
                  </dd>
                </dl>

                {report.pushBacklog.overdue && report.checks.push === 'up' ? (
                  <p className="notice">
                    The oldest queued push has waited longer than a running dispatcher would allow,
                    so the timer that drains the queue has probably stopped. Restarting the API
                    re-arms it.
                  </p>
                ) : null}

                {report.checks.push !== 'up' ? (
                  <p className="notice">
                    Push is not configured on this deployment, so these rows are expected to wait
                    until FCM credentials are set.
                  </p>
                ) : null}
              </>
            )}
          </div>

          <div className="card">
            <h2>Account retention</h2>
            <p className="notice">
              A deleted account is anonymised once its retention window closes. The six-hourly sweep
              is the only reader of that deadline, so a missed purge is a legal overrun that changes
              nothing anyone can see.
            </p>
            {report.accountRetention === undefined ? (
              <p className="notice">This API build does not report retention yet.</p>
            ) : report.accountRetention === null ? (
              <p className="notice">
                The API could not read the retention queue, so there is nothing to report here.
              </p>
            ) : (
              <>
                <dl className="meta">
                  <dt>State</dt>
                  <dd>
                    <span className={`pill ${retentionState(report.accountRetention).tone}`}>
                      {retentionState(report.accountRetention).label}
                    </span>
                  </dd>
                  <dt>Past purge date</dt>
                  <dd>{report.accountRetention.due}</dd>
                  <dt>Deleted with no purge date</dt>
                  <dd>{report.accountRetention.undated ?? '-'}</dd>
                  <dt>Oldest due</dt>
                  <dd>
                    {report.accountRetention.oldestDueAt === null
                      ? '-'
                      : `${formatDateTime(report.accountRetention.oldestDueAt)} (${humanSeconds(
                          report.accountRetention.oldestOverdueSeconds ?? 0,
                        )} overdue)`}
                  </dd>
                </dl>

                {report.accountRetention.overdue ? (
                  <p className="notice">
                    The oldest account is more than two sweep intervals past its purge date, so the
                    timer that anonymises accounts has probably stopped. Restarting the API re-arms
                    it; the rows stay overdue until a sweep runs.
                  </p>
                ) : null}

                {(report.accountRetention.undated ?? 0) > 0 ? (
                  <p className="notice">
                    These accounts were deleted without a purge date, so the sweep erases them by
                    their deletion date instead of a deadline. The backfill migration gives existing
                    rows a deadline; a count that keeps climbing means something is creating
                    deletions without one. The same count reports{' '}
                    <code>accountRetention: down</code>, so it reaches the alert probe without
                    anyone opening this page.
                  </p>
                ) : null}
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
