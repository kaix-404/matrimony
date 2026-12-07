import { Logger } from '@nestjs/common';

export interface SmsDeliveryResult {
  /** MSG91's request id for the send; null when the provider did not return one. */
  providerMessageId: string | null;
  /**
   * MSG91's balance endpoint read as zero immediately before this send.
   *
   * Advisory only: it is no longer surfaced to the caller, because for this
   * account the reading has repeatedly disagreed with the funded dashboard.
   */
  reportedZeroBalance: boolean;
}

export interface OtpSmsInput {
  /** 10-digit Indian mobile, already normalised by `IndianMobileSchema`. */
  mobile: string;
  /** The one-time code, substituted into the template's variable. */
  code: string;
}

/**
 * What the rest of the app is allowed to ask of the SMS provider. Deliberately
 * narrow: SMS exists here to carry one-time codes and nothing else.
 */
export abstract class SmsGateway {
  /**
   * False when any required credential is absent. Callers rely on this to fall
   * back to the development echo rather than attempting a send that must fail.
   */
  abstract readonly configured: boolean;

  abstract sendOtp(input: OtpSmsInput): Promise<SmsDeliveryResult>;
}

/** MSG91 Flow API. A templated send: our code travels as a template variable. */
export const MSG91_FLOW_URL = 'https://control.msg91.com/api/v5/flow/';

/**
 * MSG91's wallet balance endpoint.
 *
 * READ THIS BEFORE TRUSTING IT, AND BEFORE CHANGING IT: the authkey has to
 * travel as a *query parameter* here — the `authkey` header that the Flow API
 * honours is not read by this endpoint, and sends the request back as `201
 * error`. That also means this URL must never be logged: it carries the
 * credential in the path a proxy would record.
 *
 * The reading is a legacy figure and is NOT authoritative for the newer plans:
 * MSG91 documents no general wallet-balance API (its own FAQ asks for the use
 * case before granting one), and the account this was built against returned
 * `0` on every route while the customer's dashboard showed a funded balance.
 * It is therefore only reported, never obeyed, and never shown to a user: a
 * false zero would strand every user at the OTP screen or scare them with a
 * warning about a wallet they cannot see.
 */
export const MSG91_BALANCE_URL = 'https://control.msg91.com/api/balance.php';

/** MSG91 route 4 is transactional, which is where one-time codes are billed. */
const MSG91_TRANSACTIONAL_ROUTE = '4';

/**
 * A balance reading, or `null` when the probe could not produce one. `null` is
 * deliberately distinct from `0`: only a confirmed zero raises the flag.
 */
function parseBalance(raw: string): number | null {
  const text = raw.trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  try {
    const parsed = JSON.parse(text) as { balance?: unknown };
    const value = typeof parsed.balance === 'string' ? Number(parsed.balance) : parsed.balance;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  } catch {
    // Not JSON either, so the shape is unknown to us; treated as no reading.
  }
  return null;
}

export interface Msg91Config {
  /** MSG91 authkey (`SMS_PROVIDER_API_KEY`). */
  authKey: string;
  /** Registered sender id, e.g. `MTRIMY` (`SMS_SENDER_ID`). */
  senderId: string;
  /** MSG91 template id (`SMS_TEMPLATE_ID`) — not the DLT template id. */
  templateId: string;
  /** Template variable that holds the code, e.g. `OTP`. Case-sensitive. */
  templateVariable: string;
  /** Dialing code prefixed to a bare 10-digit number, e.g. `91`. */
  countryCode: string;
  /** Overridable for tests. */
  flowUrl?: string;
  /** Overridable for tests. */
  balanceUrl?: string;
  /** How long a balance reading is trusted, so a burst of codes costs one probe. */
  balanceCacheMs?: number;
  /** Overridable for tests. */
  timeoutMs?: number;
}

/** The response shape MSG91 returns for a Flow send. */
interface Msg91Response {
  type?: string;
  message?: string;
}

export class Msg91SmsGateway extends SmsGateway {
  private readonly logger = new Logger(Msg91SmsGateway.name);
  readonly configured: boolean;
  private readonly flowUrl: string;
  private readonly balanceUrl: string;
  private readonly balanceCacheMs: number;
  private readonly timeoutMs: number;
  private balanceReading: { value: number | null; at: number } | null = null;

  constructor(private readonly config: Msg91Config) {
    super();
    // Collected as names as well as values, because "sms is awaiting
    // credentials" in a deploy log cannot be acted on: an operator who set two
    // of the three needs to know which one is still blank. The names are env
    // variable names; a credential's value is never logged.
    const credentials = [
      { name: 'SMS_PROVIDER_API_KEY', value: config.authKey },
      { name: 'SMS_SENDER_ID', value: config.senderId },
      { name: 'SMS_TEMPLATE_ID', value: config.templateId },
    ];
    const missing = credentials.filter(
      ({ value }) => typeof value !== 'string' || value.trim() === '',
    );
    this.configured = missing.length === 0;
    this.flowUrl = config.flowUrl ?? MSG91_FLOW_URL;
    this.balanceUrl = config.balanceUrl ?? MSG91_BALANCE_URL;
    this.balanceCacheMs = config.balanceCacheMs ?? 60_000;
    this.timeoutMs = config.timeoutMs ?? 10_000;

    if (!this.configured) {
      // Not fatal at boot: in development the controller echoes the code
      // instead. In production the controller fails closed with a 503 rather
      // than a silently undelivered code, and `/health/ready` reports
      // `sms: down` for as long as this line keeps appearing.
      this.logger.warn(
        `MSG91 SMS is not configured; one-time codes will not be sent. Unset: ${missing
          .map(({ name }) => name)
          .join(', ')}`,
      );
    } else {
      // The one thing a blank SMS cannot tell you. MSG91 answers `success` and
      // bills the send even when the recipient's variable keys do not match the
      // template's placeholder; the message then arrives with the code's slot
      // empty, which looks identical to a working integration from every other
      // angle. Logging the name we send turns "the SMS has no code" into a
      // one-line check here instead of a hunt through the vendor dashboard.
      //
      // Not a secret: it is the placeholder name of the approved DLT template.
      this.logger.log(
        `MSG91 flow sends: template ${config.templateId}, variable "${config.templateVariable}", sender ${config.senderId}`,
      );
    }
  }

  async sendOtp({ mobile, code }: OtpSmsInput): Promise<SmsDeliveryResult> {
    if (!this.configured) {
      throw new Error('MSG91 is not configured');
    }

    const reportedZeroBalance = await this.noteIfBalanceLooksEmpty();

    // The Flow API addresses the send with `flow_id` plus a `recipients` array:
    // the number and that template's variables live on the recipient, not at the
    // top level of the body. Variables are keyed by the name given when the
    // template was created on MSG91, case included.
    const payload = {
      flow_id: this.config.templateId,
      sender: this.config.senderId,
      recipients: [
        {
          mobiles: this.toInternational(mobile),
          [this.config.templateVariable]: code,
        },
      ],
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    let raw: string;
    try {
      response = await fetch(this.flowUrl, {
        method: 'POST',
        headers: {
          authkey: this.config.authKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      raw = await response.text();
    } finally {
      clearTimeout(timer);
    }

    const parsed = this.parse(raw);

    // MSG91 answers 200 with `{ type: "error" }` for some failures, so the body
    // is checked as well as the status. A send is successful only when both say
    // so; anything else must surface, because a code that never left the vendor
    // strands the user at the OTP screen.
    if (!response.ok || parsed?.type !== 'success') {
      // The body can echo the rejected template but never the authkey, so it is
      // safe to include; the key is kept out of the message regardless.
      throw new Error(
        `MSG91 rejected the send (HTTP ${response.status}): ${
          parsed?.message ?? raw.slice(0, 200)
        }`,
      );
    }

    return { providerMessageId: parsed?.message ?? null, reportedZeroBalance };
  }

  /**
   * Reads the legacy balance endpoint and notes when it claims zero, then sends
   * anyway.
   *
   * MSG91 accepts a Flow request, answers `type: "success"` with a request id,
   * and can drop the message afterwards for want of credit, which to this
   * gateway is indistinguishable from a delivered code. The balance endpoint is
   * a legacy figure that has reported zero for accounts the customer could see
   * funded, so this is a debug log only: it never blocks a send and never
   * reaches a user's screen.
   *
   * Fail-open by construction: no reading (unreachable, unparseable) is not a
   * zero, and a zero does not stop the send.
   */
  private async noteIfBalanceLooksEmpty(): Promise<boolean> {
    const balance = await this.currentBalance();
    if (balance === null || balance > 0) return false;

    this.logger.debug('MSG91 balance endpoint read as zero before this send; sending anyway.');
    return true;
  }

  private async currentBalance(): Promise<number | null> {
    // eslint-disable-next-line no-restricted-syntax -- in-memory balance cache age; elapsed, not a boundary
    const now = Date.now();
    if (this.balanceReading && now - this.balanceReading.at < this.balanceCacheMs) {
      return this.balanceReading.value;
    }
    const value = await this.fetchBalance();
    this.balanceReading = { value, at: now };
    return value;
  }

  private async fetchBalance(): Promise<number | null> {
    // Built as a URL so the key is encoded rather than pasted into a string that
    // might later be logged with the rest of the request.
    const url = new URL(this.balanceUrl);
    url.searchParams.set('authkey', this.config.authKey);
    url.searchParams.set('type', MSG91_TRANSACTIONAL_ROUTE);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) return null;
      return parseBalance(await response.text());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private parse(raw: string): Msg91Response | null {
    try {
      return JSON.parse(raw) as Msg91Response;
    } catch {
      return null;
    }
  }

  private toInternational(mobile: string): string {
    const digits = mobile.replace(/[^\d]/g, '');
    // A number longer than ten digits already carries a country code; prefixing
    // it again would produce an undeliverable "91919876543210".
    return digits.length > 10 ? digits : `${this.config.countryCode}${digits}`;
  }
}
