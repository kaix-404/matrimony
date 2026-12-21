/**
 * The identity-verification seam.
 *
 * Cashfree Secure ID is the only supplier (client decision 2026-10-01), but it
 * sits behind an abstract class for the same two reasons the payment gateway
 * does: tests must exercise the flow without network or credentials, and
 * section 46 keeps the vendor out of the rest of the code so a supplier change
 * touches this file alone.
 *
 * The vendor is treated as a source of *assertions*. A webhook saying a check
 * passed is not taken as authority on its own — it is accepted only when the
 * signature over the raw body verifies, and only for a verification row this
 * server created, which is what stops a forged or replayed callback from
 * unlocking an account.
 */

import {
  constants,
  createHmac,
  createPublicKey,
  publicEncrypt,
  timingSafeEqual,
  type KeyObject,
  type PublicKeyInput,
} from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ProxyAgent } from 'undici';
import type { Env } from '../config/env';

/** A DigiLocker consent session, as the supplier created it. */
export interface DigiLockerSession {
  /** Cashfree's `reference_id`, kept for reconciliation and webhook fallback. */
  providerReference: string;
  /** The one-time consent URL the user must open. */
  url: string;
  /**
   * When the URL stops working. Cashfree documents ten minutes; it is stored so
   * the app can tell "start again" apart from "waiting on the user".
   */
  expiresAt: Date;
}

/**
 * What the supplier says about a session whose webhook never arrived.
 *
 * `status` keeps Cashfree's own vocabulary (`PENDING`, `AUTHENTICATED`,
 * `EXPIRED`, `CONSENT_DENIED`, `FAILED`) rather than our stored one: the
 * mapping to `IdentityVerificationStatus` is a decision the service makes, and
 * hiding an unmodelled value here would turn a new supplier status into a
 * silently verified account.
 */
export interface DigiLockerStatus {
  status: string;
  userDetails?: { name?: string; dob?: string };
}

/**
 * Whether Secure ID calls carry a 2FA signature.
 *
 * Three states, because `off` and `unusable` are different deployments: one
 * chose the dashboard's IP whitelist as its second factor, the other set a key
 * this process cannot read. Folding the two into one boolean reports the second
 * as unconfigured, which sends an operator looking for a credential that is
 * already there.
 */
export type TwoFactorSigning = 'off' | 'parsed' | 'unusable';

export abstract class VerificationGateway {
  /** False when the supplier credentials are absent; callers must fail closed. */
  abstract readonly configured: boolean;

  /**
   * Whether the 2FA key parsed, which the credentials alone cannot answer.
   *
   * Read by readiness so "is KYC configured" and "will the check be signed"
   * stay separate questions: with Public Key chosen in the dashboard, a key
   * that does not parse makes every call answer `x-cf-signature missing`
   * while `configured` is still true.
   */
  abstract readonly twoFactorSigning: TwoFactorSigning;

  /**
   * Creates the DigiLocker consent URL for one verification attempt.
   *
   * `verificationId` is our own row id, sent as Cashfree's `verification_id`.
   * That is what makes the callback attributable: the webhook carries it back,
   * so the service can find the exact attempt it created instead of guessing
   * from a phone number or a name.
   */
  abstract createDigiLockerSession(input: { verificationId: string }): Promise<DigiLockerSession>;

  /**
   * Reads the current status of a DigiLocker session.
   *
   * The webhook is the normal path; this is the recovery path for a delivery
   * that never arrived (a sleeping instance, a supplier retry that expired).
   * Read by `verification_id` — our own row id — so the answer is attributable
   * to the exact attempt this server created, never to a phone number or a name.
   */
  abstract fetchDigiLockerStatus(input: {
    verificationId: string;
    providerReference?: string | null;
  }): Promise<DigiLockerStatus>;

  /**
   * Verifies a Secure ID webhook.
   *
   * Cashfree signs `timestamp + rawBody` with the client secret and sends the
   * result Base64-encoded in `x-webhook-signature`, with the timestamp in
   * `x-webhook-timestamp`. The raw body is required — re-serialising the parsed
   * JSON changes key order and spacing and would fail verification for reasons
   * unrelated to tampering. This is a different scheme from the Razorpay
   * payment webhook (`body|secret`, hex), which is why it lives here rather
   * than being shared.
   */
  abstract verifyWebhookSignature(
    rawBody: string,
    signature: string | undefined,
    timestamp: string | undefined,
  ): boolean;
}

/** How long a DigiLocker consent URL stays valid, per Cashfree's docs. */
const DIGILOCKER_URL_TTL_MS = 10 * 60_000;

/** Supplier call budget: a hung request must not hold an HTTP request open. */
const VENDOR_TIMEOUT_MS = 15_000;

/**
 * The API version Cashfree asks for alongside a 2FA signature.
 *
 * Their guidance is explicit: a request carrying a signature also carries
 * `x-api-version`, and a valid signature without it is still answered as a
 * mismatch. This is the version their own example names.
 */
const SECURE_ID_API_VERSION = '2022-09-13';

@Injectable()
export class CashfreeVerificationGateway extends VerificationGateway {
  private readonly logger = new Logger(CashfreeVerificationGateway.name);
  private readonly baseUrl: string;
  readonly configured: boolean;
  /** The public key 2FA signatures are encrypted with; null when unset. */
  private readonly signatureKey: KeyObject | null;
  readonly twoFactorSigning: TwoFactorSigning;
  /** Routes calls through a fixed IPv4 address; null means a direct call. */
  private readonly proxyAgent: ProxyAgent | null;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    environment: 'sandbox' | 'production',
    twoFactorPublicKey: string | undefined = '',
    proxyUrl: string | undefined = '',
  ) {
    super();
    this.baseUrl =
      environment === 'production'
        ? 'https://api.cashfree.com/verification'
        : 'https://sandbox.cashfree.com/verification';

    this.configured =
      typeof this.clientId === 'string' &&
      this.clientId.trim() !== '' &&
      typeof this.clientSecret === 'string' &&
      this.clientSecret.trim() !== '';

    // Cashfree requires the calling public IPv4 address on its whitelist in
    // both environments. Render's outbound addresses are shared and can
    // change, so calls can go through an HTTP(S) proxy with one fixed address.
    this.proxyAgent = buildProxyAgent(proxyUrl, this.logger);

    // Parsed once, because the key is static and a call has a 15-second
    // budget: re-reading a PEM per request would be work for no reason.
    this.signatureKey = parseTwoFactorKey(twoFactorPublicKey);
    const hasKeySetting =
      typeof twoFactorPublicKey === 'string' && twoFactorPublicKey.trim() !== '';
    this.twoFactorSigning =
      this.signatureKey !== null ? 'parsed' : hasKeySetting ? 'unusable' : 'off';
    if (this.twoFactorSigning === 'parsed') {
      this.logger.log(
        'Cashfree Secure ID 2FA signatures are enabled; every call carries x-cf-signature.',
      );
    } else if (this.twoFactorSigning === 'unusable') {
      // Set but unusable, which is the worse state: the operator believes the
      // host no longer depends on whitelisting, while every call would be
      // answered "x-cf-signature missing in the request header".
      this.logger.error(
        'CASHFREE_2FA_PUBLIC_KEY is not a usable public key — calls will carry no 2FA signature.',
      );
    }

    if (!this.configured) {
      // Loud, not fatal: the API must boot without KYC credentials so the rest
      // of the product can be developed and deployed. Every attempt to start a
      // verification fails closed in `createDigiLockerSession`.
      this.logger.warn(
        'CASHFREE_CLIENT_ID/CASHFREE_CLIENT_SECRET are empty — identity verification will reject.',
      );
    } else {
      // Operators need to know which tenant they are talking to: sandbox and
      // production credentials are not interchangeable, and Cashfree rejects a
      // test secret on the production host with a validation error rather than
      // anything that reads like a configuration mistake.
      this.logger.log(`Cashfree Secure ID configured against ${this.baseUrl}`);
    }
  }

  async createDigiLockerSession(input: { verificationId: string }): Promise<DigiLockerSession> {
    if (!this.configured) {
      throw new Error('Cashfree Secure ID is not configured; cannot create a DigiLocker session');
    }

    // `redirect_url` is deliberately omitted. It is where Cashfree sends the
    // browser after consent, and this product's journey continues in the app:
    // the consent screen reports back through the webhook, and the app re-reads
    // `GET /verification/status` when it regains focus. Inventing a web page to
    // redirect to would be a feature we do not have.
    //
    // Only AADHAAR is requested: it is the one document D9 asks for, and asking
    // for PAN or a driving licence would collect identity data with no purpose.
    const response = await this.call(`${this.baseUrl}/digilocker`, {
      method: 'POST',
      headers: {
        ...this.requestHeaders(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        verification_id: input.verificationId,
        document_requested: ['AADHAAR'],
        user_flow: 'signin',
      }),
      signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
    });

    const text = await response.text();

    if (!response.ok) {
      // The vendor's body explains the refusal (bad credentials, an IP that is
      // not whitelisted, a duplicate verification id). It is kept in the error
      // for the server log; the controller never forwards it to a client.
      throw new Error(
        `Cashfree DigiLocker URL creation failed (HTTP ${response.status}): ${text.slice(0, 400)}`,
      );
    }

    let payload: { url?: unknown; reference_id?: unknown; verification_id?: unknown };
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      throw new Error('Cashfree DigiLocker URL creation returned a non-JSON body');
    }

    if (typeof payload.url !== 'string' || payload.url === '') {
      // A success status with no URL is still a failed session: the user has
      // nothing to open, and pretending otherwise would park them on a screen
      // waiting for a browser that never launches.
      throw new Error('Cashfree DigiLocker URL creation returned no consent URL');
    }

    const reference = payload.reference_id ?? payload.verification_id ?? input.verificationId;

    return {
      providerReference: String(reference),
      url: payload.url,
      // eslint-disable-next-line no-restricted-syntax -- the vendor enforces this link TTL against real time; the stamp must agree with their clock, not ours
      expiresAt: new Date(Date.now() + DIGILOCKER_URL_TTL_MS),
    };
  }

  async fetchDigiLockerStatus(input: {
    verificationId: string;
    providerReference?: string | null;
  }): Promise<DigiLockerStatus> {
    if (!this.configured) {
      throw new Error('Cashfree Secure ID is not configured; cannot read a DigiLocker status');
    }

    // `verification_id` rather than `reference_id`: it is the id this server
    // minted for the attempt, so a supplier that recycled a reference could
    // never hand us someone else's result.
    const query = new URLSearchParams({ verification_id: input.verificationId });
    const response = await this.call(`${this.baseUrl}/digilocker?${query.toString()}`, {
      method: 'GET',
      headers: this.requestHeaders(),
      signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
    });

    const text = await response.text();

    if (!response.ok) {
      // A 403 here is the supplier refusing this host's IP, not a bug in the
      // call; the body names it, and the sweeper logs it once per sweep.
      throw new Error(
        `Cashfree DigiLocker status failed (HTTP ${response.status}): ${text.slice(0, 400)}`,
      );
    }

    let payload: { status?: unknown; user_details?: unknown };
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      throw new Error('Cashfree DigiLocker status returned a non-JSON body');
    }

    if (typeof payload.status !== 'string' || payload.status === '') {
      throw new Error('Cashfree DigiLocker status returned no status');
    }

    const details =
      typeof payload.user_details === 'object' && payload.user_details !== null
        ? (payload.user_details as Record<string, unknown>)
        : {};

    const userDetails: { name?: string; dob?: string } = {};
    if (typeof details.name === 'string') userDetails.name = details.name;
    if (typeof details.dob === 'string') userDetails.dob = details.dob;

    return { status: payload.status.toUpperCase(), userDetails };
  }

  /**
   * One Secure ID call, through the proxy when one is configured.
   *
   * `dispatcher` is undici's per-request option on Node's global `fetch`.
   * Passing it only on these calls keeps the rest of the API on its own
   * network path: the proxy exists for Cashfree's IPv4 whitelist alone.
   */
  private call(url: string, init: RequestInit): Promise<Response> {
    if (this.proxyAgent === null) return fetch(url, init);
    const proxied: RequestInit & { dispatcher: ProxyAgent } = {
      ...init,
      dispatcher: this.proxyAgent,
    };
    return fetch(url, proxied);
  }

  /**
   * The headers one Secure ID call carries.
   *
   * Cashfree's 2FA is an encryption with the *public* key the dashboard
   * issued: `Base64(RSA-OAEP-SHA1("{client id}.{unix seconds}"))`, sent as
   * `x-cf-signature`. There is no private key on this side — the pair is
   * generated in their dashboard and only the public half is downloaded, so the
   * vendor is the only holder of what decrypts the value.
   *
   * Built per call rather than cached: a signature is valid for five minutes,
   * and a long-lived process would otherwise start presenting an expired one to
   * every request.
   */
  private requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'x-client-id': this.clientId,
      'x-client-secret': this.clientSecret,
    };
    if (this.signatureKey === null) return headers;

    // eslint-disable-next-line no-restricted-syntax -- vendor request signature window, checked against real time on their side
    const timestamp = Math.floor(Date.now() / 1000);
    headers['x-cf-signature'] = publicEncrypt(
      {
        key: this.signatureKey,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha1',
      },
      Buffer.from(`${this.clientId}.${timestamp}`, 'utf8'),
    ).toString('base64');
    // A signature without the version header is still answered as a mismatch,
    // which is why the two travel together.
    headers['x-api-version'] = SECURE_ID_API_VERSION;
    return headers;
  }

  verifyWebhookSignature(
    rawBody: string,
    signature: string | undefined,
    timestamp: string | undefined,
  ): boolean {
    if (!this.configured) {
      this.logger.error('CASHFREE_CLIENT_SECRET is empty — cannot verify webhooks, rejecting.');
      return false;
    }
    if (typeof signature !== 'string' || signature.length === 0) return false;
    if (typeof timestamp !== 'string' || timestamp.length === 0) return false;
    if (rawBody.length === 0) return false;

    const expected = createHmac('sha256', this.clientSecret)
      .update(`${timestamp}${rawBody}`)
      .digest('base64');

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    // timingSafeEqual throws on a length mismatch, so the lengths are compared
    // first. That early return is safe: a wrong-length signature cannot be the
    // right one.
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}

/**
 * Builds the supplier client from the environment.
 *
 * Exported so readiness can report whether KYC is configured without importing
 * the module that owns the vendor: that module pulls in the whole auth graph,
 * and a health check has no business instantiating it. The gateway is stateless,
 * so a second instance reads the same environment and behaves identically.
 */
export function createVerificationGateway(env: Env): VerificationGateway {
  return new CashfreeVerificationGateway(
    env.CASHFREE_CLIENT_ID,
    env.CASHFREE_CLIENT_SECRET,
    env.CASHFREE_ENVIRONMENT,
    env.CASHFREE_2FA_PUBLIC_KEY,
    env.CASHFREE_PROXY_URL,
  );
}

/**
 * Builds the proxy agent for Secure ID calls, or null for a direct call.
 *
 * An unusable value is an error in the log, not a crash: identity verification
 * then behaves as it did before the setting existed, and a deployment that runs
 * without a proxy keeps booting. The value is never echoed, because a proxy URL
 * can carry a username and password.
 */
function buildProxyAgent(proxyUrl: string | undefined, logger: Logger): ProxyAgent | null {
  const url = typeof proxyUrl === 'string' ? proxyUrl.trim() : '';
  if (url === '') return null;
  try {
    const agent = new ProxyAgent(url);
    logger.log('Cashfree Secure ID calls go through CASHFREE_PROXY_URL.');
    return agent;
  } catch {
    logger.error(
      'CASHFREE_PROXY_URL is not a usable http(s) proxy URL — Cashfree calls will go direct.',
    );
    return null;
  }
}

/**
 * The dashboard's public key, however it was pasted into the environment.
 *
 * Four shapes are accepted because each is what an operator actually ends up
 * with: the PEM text with real newlines, the same text pasted as one line with
 * `\n` escapes, the whole file Base64-encoded, which is what a secret becomes
 * when the file is copied through a shell, and the bare Base64 public key that
 * the Cashfree sandbox dashboard shows, which is the DER structure without the
 * PEM header lines.
 *
 * Null for an empty value or when none of them parse, so a bad key disables the
 * signature instead of failing every Secure ID call with an unrelated error.
 */
function parseTwoFactorKey(value: string | undefined): KeyObject | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') return null;

  const candidates: (string | PublicKeyInput)[] = [raw, raw.replace(/\\n/g, '\n')];
  if (!raw.includes('-----BEGIN')) {
    const decoded = Buffer.from(raw, 'base64');
    candidates.push(decoded.toString('utf8'));
    // A bare Base64 public key decodes to DER bytes, not to PEM text, so the
    // bytes themselves are tried as a SubjectPublicKeyInfo structure.
    candidates.push({ key: decoded, format: 'der', type: 'spki' });
  }

  for (const candidate of candidates) {
    try {
      return createPublicKey(candidate);
    } catch {
      // Try the next shape; only the last failure ends the search.
    }
  }
  return null;
}
