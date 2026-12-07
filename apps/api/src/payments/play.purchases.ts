/**
 * Google Play Billing: proving a purchase, then acknowledging it.
 *
 * A Play purchase is started by Google's own sheet on the device, so this API
 * creates no order and never sees a card. What it does own is the one fact the
 * entitlement depends on: whether the purchase token the app presents is a real,
 * completed purchase of the product this payment priced. That is asked of the
 * Play Developer API with a service account, and the answer is authoritative —
 * a token is a string an app can invent, so nothing is granted on the app's word
 * any more than an unlock is granted on a Razorpay client's "payment succeeded".
 *
 * Written on `node:crypto` rather than through a Google SDK, for the reason the
 * FCM gateway gives: the SDK would be pulled in for two HTTP calls and one RS256
 * assertion. The assertion shape, the cached access token and its refresh are
 * the same, so a reader who knows one file knows the other.
 *
 * Acknowledgement is part of selling rather than a courtesy: Play refunds a
 * purchase that nobody acknowledges within three days. The caller acknowledges
 * only after the entitlement is committed, which is what leaves a purchase we
 * refused — an amount mismatch, say — unacknowledged so that Play takes it back.
 */

import { Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';

export const PLAY_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const PLAY_API_BASE = 'https://androidpublisher.googleapis.com';
export const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

/** `purchaseState` as the API spells it in numbers. */
export const PLAY_PURCHASE_STATE = {
  purchased: 0,
  cancelled: 1,
  pending: 2,
} as const;

/** `acknowledgementState`: 0 needs acknowledging, 1 already is. */
export const PLAY_ACKNOWLEDGEMENT_STATE = {
  pending: 0,
  acknowledged: 1,
} as const;

/**
 * `purchaseType` as the API spells it.
 *
 * A promo-code purchase is a completed purchase of the product like any other,
 * but the code is what paid for it: Play reports its price as zero, so the
 * price cannot be compared with the snapshot the order was priced from.
 */
export const PLAY_PURCHASE_TYPE = {
  test: 0,
  promo: 1,
  reward: 2,
} as const;

/** Micros in one paisa: the API prices in 1e-6, our snapshot in 1e-2. */
const MICROS_PER_MINOR = 10_000;

/**
 * One purchase as Google describes it.
 *
 * `amountMinor` is undefined when the response carries no usable price rather
 * than zero: every caller compares it against the amount snapshotted before the
 * charge, and an absent price must fail that comparison instead of passing it.
 */
export interface PlayPurchase {
  productId: string;
  /** Echoed from the request, so a caller never re-reads the body it sent. */
  purchaseToken: string;
  /** Play's order id (`GPA.1234-5678-…`), the human-readable receipt. */
  orderId: string | null;
  purchaseState: number;
  acknowledgementState: number;
  amountMinor: number | undefined;
  currency: string;
  quantity: number;
  /** 0 test, 1 promo, 2 reward. Null when Play does not say. */
  purchaseType: number | null;
  /** Google's own object, stored as the audit payload of the settlement. */
  raw: Record<string, unknown>;
}

/**
 * Play says this token is not a purchase of this product — an unknown token, a
 * refunded one, a different package's.
 *
 * Separate from a transport failure because the two call for opposite answers:
 * this is a refusal the caller should hear, while an unreachable Google is a
 * retry.
 */
export class PlayPurchaseRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlayPurchaseRejected';
  }
}

export interface PlayPurchasesConfig {
  /** The service-account JSON as a single string (`PLAY_SERVICE_ACCOUNT_JSON`). */
  serviceAccountJson: string | undefined;
  /** The application id the products belong to (`PLAY_PACKAGE_NAME`). */
  packageName: string | undefined;
  /** Overridable for tests. */
  tokenUrl?: string;
  /** Overridable for tests. */
  baseUrl?: string;
  /** Overridable for tests. */
  timeoutMs?: number;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

interface CachedToken {
  value: string;
  expiresAtMs: number;
}

export class PlayPurchasesClient {
  private readonly logger = new Logger(PlayPurchasesClient.name);
  readonly configured: boolean;
  private readonly account: ServiceAccount | null;
  private readonly packageName: string;
  private readonly tokenUrl: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private cached: CachedToken | null = null;

  constructor(config: PlayPurchasesConfig) {
    this.tokenUrl = config.tokenUrl ?? PLAY_TOKEN_URL;
    this.baseUrl = config.baseUrl ?? PLAY_API_BASE;
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.packageName = typeof config.packageName === 'string' ? config.packageName.trim() : '';
    this.account = this.parseAccount(config.serviceAccountJson);
    this.configured = this.account !== null && this.packageName !== '';

    if (!this.configured) {
      this.logger.warn(
        'Play Billing is not configured: PLAY_SERVICE_ACCOUNT_JSON and PLAY_PACKAGE_NAME ' +
          'are needed to verify a purchase.',
      );
    }
  }

  /** Read one purchase. Throws `PlayPurchaseRejected` when Play refuses the token. */
  async getPurchase(productId: string, purchaseToken: string): Promise<PlayPurchase> {
    const path =
      `/androidpublisher/v3/applications/${encodeURIComponent(this.packageName)}` +
      `/purchases/products/${encodeURIComponent(productId)}` +
      `/tokens/${encodeURIComponent(purchaseToken)}`;

    const body = await this.request('GET', path);
    return parsePurchase(body, productId, purchaseToken);
  }

  /**
   * Tell Play the purchase has been delivered, so it is not refunded.
   *
   * A purchase that is already acknowledged answers `400`, which is the state
   * this method is trying to reach and therefore success. Every other failure is
   * raised: the caller logs it and retries on the next verification, because the
   * entitlement is already committed and Play's refund clock is the only thing
   * still moving.
   */
  async acknowledge(productId: string, purchaseToken: string): Promise<void> {
    const path =
      `/androidpublisher/v3/applications/${encodeURIComponent(this.packageName)}` +
      `/purchases/products/${encodeURIComponent(productId)}` +
      `/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`;

    try {
      await this.request('POST', path, {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Play's own wording is "The purchase has already been acknowledged.",
      // with "been" in it — matching only "already acknowledged" missed that
      // sentence, so a retry of an acknowledged purchase was logged as a failed
      // acknowledgement and Play's three-day refund clock looked unstopped.
      if (/already (?:been )?acknowledged/i.test(message)) return;
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<unknown> {
    if (!this.account) {
      throw new Error('Play Billing is not configured; cannot read a purchase');
    }

    // One retry on 401 only: a cached access token can be revoked out from under
    // us, and refreshing then is cheap. Anything else is surfaced instead of
    // retried, so a bad product id does not become two bad product ids.
    let token = await this.accessToken();
    let response = await this.send(method, path, token, payload);
    if (response.status === 401) {
      this.cached = null;
      token = await this.accessToken();
      response = await this.send(method, path, token, payload);
    }

    const raw = await response.text();

    if (response.ok) return parseJson(raw);

    // 400, 404 and 410 are how Play answers "that token is not a purchase of
    // this product": the token is wrong, the product id is wrong, or the
    // purchase was refunded. None of them is retryable.
    if (response.status === 400 || response.status === 404 || response.status === 410) {
      throw new PlayPurchaseRejected(
        `Play rejected the purchase (HTTP ${response.status}): ${raw.slice(0, 300)}`,
      );
    }

    throw new Error(`Play API request failed (HTTP ${response.status}): ${raw.slice(0, 300)}`);
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    accessToken: string,
    payload?: unknown,
  ): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  private parseAccount(json: string | undefined): ServiceAccount | null {
    if (typeof json !== 'string' || json.trim() === '') return null;
    try {
      const parsed = JSON.parse(json) as Partial<ServiceAccount>;
      if (
        typeof parsed.client_email === 'string' &&
        parsed.client_email !== '' &&
        typeof parsed.private_key === 'string' &&
        parsed.private_key !== ''
      ) {
        return { client_email: parsed.client_email, private_key: parsed.private_key };
      }
      return null;
    } catch {
      // A malformed credential is the same as no credential: checkout refuses,
      // and the process does not fail to boot over it.
      this.logger.error('PLAY_SERVICE_ACCOUNT_JSON is not valid JSON; Play Billing stays off.');
      return null;
    }
  }

  private async accessToken(): Promise<string> {
    // eslint-disable-next-line no-restricted-syntax -- in-process token cache TTL; elapsed, not a calendar boundary
    if (this.cached && this.cached.expiresAtMs - 60_000 > Date.now()) {
      return this.cached.value;
    }

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: this.signAssertion(),
    });

    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const raw = await response.text();

    if (!response.ok) {
      throw new Error(`Play token exchange failed (HTTP ${response.status}): ${raw.slice(0, 200)}`);
    }

    const parsed = parseJson(raw) as { access_token?: string; expires_in?: number } | null;
    if (!parsed?.access_token) {
      throw new Error('Play token exchange returned no access_token');
    }

    this.cached = {
      value: parsed.access_token,
      // eslint-disable-next-line no-restricted-syntax -- in-process token cache TTL; elapsed, not a calendar boundary
      expiresAtMs: Date.now() + (parsed.expires_in ?? 3600) * 1000,
    };
    return parsed.access_token;
  }

  /** A self-signed RS256 JWT the token endpoint accepts for the publishing scope. */
  private signAssertion(): string {
    const account = this.account as ServiceAccount;
    // eslint-disable-next-line no-restricted-syntax -- vendor-signed JWT `iat`; Google validates it against real time
    const iat = Math.floor(Date.now() / 1000);
    const signingInput = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
      iss: account.client_email,
      scope: PLAY_SCOPE,
      aud: this.tokenUrl,
      iat,
      exp: iat + 3600,
    })}`;
    const signature = createSign('RSA-SHA256')
      .update(signingInput)
      .sign(account.private_key)
      .toString('base64url');
    return `${signingInput}.${signature}`;
  }
}

/**
 * Reduce the API's purchase object to what a settlement decision reads.
 *
 * Exported separately from the client so the shape can be tested without the
 * network — the price conversion in particular, where a mistake is a hundredfold
 * overcharge or a purchase nobody can grant.
 */
export function parsePurchase(
  body: unknown,
  productId: string,
  purchaseToken: string,
): PlayPurchase {
  if (typeof body !== 'object' || body === null) {
    throw new PlayPurchaseRejected('Play returned no purchase object');
  }
  const record = body as Record<string, unknown>;

  const purchaseState = toInt(record.purchaseState);
  if (purchaseState === undefined) {
    // The state is the only field whose absence makes the answer unusable, so
    // it is the one that refuses rather than degrading to a default.
    throw new PlayPurchaseRejected('Play returned a purchase with no purchaseState');
  }

  const micros = toInt(record.priceAmountMicros);

  return {
    productId,
    purchaseToken,
    orderId: typeof record.orderId === 'string' && record.orderId !== '' ? record.orderId : null,
    purchaseState,
    acknowledgementState: toInt(record.acknowledgementState) ?? PLAY_ACKNOWLEDGEMENT_STATE.pending,
    // Micros to paise, and only when the result is a whole paisa: a price Play
    // reports at sub-paise precision cannot equal a snapshot rounded to two
    // decimals, and pretending it can would grant on an unverified amount.
    amountMinor:
      micros !== undefined && micros >= 0 && micros % MICROS_PER_MINOR === 0
        ? micros / MICROS_PER_MINOR
        : undefined,
    currency: typeof record.priceCurrencyCode === 'string' ? record.priceCurrencyCode : '',
    quantity: toInt(record.quantity) ?? 1,
    purchaseType: toInt(record.purchaseType) ?? null,
    raw: record,
  };
}

/** Play sends its 64-bit counters as strings, so both forms are read. */
function toInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
