#!/usr/bin/env node
/**
 * Checks that each provider credential in this environment actually works.
 *
 *   node scripts/check-provider-keys.mjs
 *   npm run keys:check
 *   node scripts/check-provider-keys.mjs --json
 *
 * A key that is present is not a key that works: `/health/ready` answers "set",
 * not "valid", and a vendor that refuses a credential looks the same from
 * outside as one that was never called. Each check here makes the smallest real
 * call the provider offers and reads only the answer. Nothing is charged, no
 * message is sent and no record is created: each request is a read, or an
 * authentication that fails before any work starts.
 *
 * No secret value is printed, not even truncated or masked. A result names the
 * variable and says what the vendor answered, and vendor messages are trimmed
 * to their first line so an error body cannot carry a credential back into a
 * terminal, a log or a support ticket.
 *
 * The result is three states, because two of them would hide a real problem:
 * `ok` is a vendor that accepted the credential, `failed` is one that refused
 * it, and `check` means "cannot be proved from here" — a webhook secret, or a
 * credential this build does not use.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { constants, createPublicKey, createSign, publicEncrypt } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const asJson = process.argv.slice(2).includes('--json');

/**
 * The Secure ID public key, parsed the ways the API accepts it.
 *
 * The dashboard issues only a public half, so the server signs nothing: every
 * call encrypts `{client id}.{unix seconds}` with this key and lets the vendor
 * decrypt it. Null means the value is empty or cannot be read, which is why
 * the answer is reported separately from the credential pair.
 */
function parseTwoFactorKey(raw) {
  const text = raw.trim();
  if (text === '') return null;
  const candidates = [text, text.replace(/\\n/g, '\n')];
  if (!text.includes('-----BEGIN')) {
    const decoded = Buffer.from(text, 'base64');
    candidates.push(decoded.toString('utf8'));
    // The sandbox dashboard gives the bare Base64 DER body, without PEM lines.
    candidates.push({ key: decoded, format: 'der', type: 'spki' });
  }
  for (const candidate of candidates) {
    try {
      return createPublicKey(candidate);
    } catch {
      // Try the next shape.
    }
  }
  return null;
}

/**
 * Reads the repository `.env`, the same file the API loads for a local run.
 *
 * dotenv is resolved from the API package rather than from this script's
 * directory: it is the API's dependency, so it is found whether npm hoisted it
 * to the root or kept it in `apps/api/node_modules`. Values already in the
 * environment win, which is how CI and a Render shell inject their own.
 */
function loadRootEnv() {
  const file = resolve(root, '.env');
  if (!existsSync(file)) {
    return false;
  }
  const require = createRequire(resolve(root, 'apps/api/package.json'));
  const dotenv = require('dotenv');
  dotenv.config({ path: file, override: false, quiet: true });
  return true;
}

const envLoaded = loadRootEnv();

const value = (name) => (process.env[name] ?? '').trim();
const isSet = (name) => value(name) !== '';

/** One line of a vendor message, so an error body cannot flood the output. */
const firstLine = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 140);

const results = [];
const record = (name, state, detail) => results.push({ name, state, detail });

/** A request with a time budget; never throws, because a timeout is a result. */
async function send(url, init = {}) {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    return { status: 0, text: error instanceof Error ? error.message : String(error) };
  }
}

/** Base64url JSON, for the JWT assertions Google's token endpoint accepts. */
const base64url = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');

// --- Razorpay (payments) -----------------------------------------------------
// A read of one payment. The answer is empty on an account with no charges,
// which is still proof the key pair signed the request and the account behind
// it accepted the pair.
if (isSet('RAZORPAY_KEY_ID') && isSet('RAZORPAY_KEY_SECRET')) {
  const credentials = Buffer.from(
    `${value('RAZORPAY_KEY_ID')}:${value('RAZORPAY_KEY_SECRET')}`,
  ).toString('base64');
  const result = await send('https://api.razorpay.com/v1/payments?count=1', {
    headers: { authorization: `Basic ${credentials}`, accept: 'application/json' },
  });
  // The key id's prefix is public by design; it names the mode, not the secret.
  const mode = value('RAZORPAY_KEY_ID').startsWith('rzp_live_')
    ? 'live'
    : value('RAZORPAY_KEY_ID').startsWith('rzp_test_')
      ? 'test'
      : 'unrecognised';
  record(
    'RAZORPAY_KEY_ID / KEY_SECRET',
    result.status === 200 ? 'ok' : 'failed',
    result.status === 200
      ? `accepted (HTTP 200), ${mode} mode`
      : `HTTP ${result.status}: ${firstLine(result.text)}`,
  );
} else {
  record('RAZORPAY_KEY_ID / KEY_SECRET', 'check', 'not set, checkout cannot start');
}

// The webhook secret signs a delivery; only a real delivery proves it, and
// replaying one from here would mean writing to the payments table.
record(
  'RAZORPAY_WEBHOOK_SECRET',
  'check',
  isSet('RAZORPAY_WEBHOOK_SECRET')
    ? 'set; only a real webhook delivery proves it'
    : 'not set, a charge would go unconfirmed',
);

// --- Cashfree Secure ID (identity) ------------------------------------------
// A read of a verification that does not exist. It is answered with an error
// whatever the credentials are, so the status is what carries the verdict:
// 401 is a refused pair, 403 is a pair the vendor accepts but will not use from
// this address, and any other answer means authentication passed.
const cashfreeKey = parseTwoFactorKey(value('CASHFREE_2FA_PUBLIC_KEY'));
if (isSet('CASHFREE_CLIENT_ID') && isSet('CASHFREE_CLIENT_SECRET')) {
  const environment = value('CASHFREE_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
  const host =
    environment === 'production'
      ? 'https://api.cashfree.com/verification'
      : 'https://sandbox.cashfree.com/verification';
  const headers = {
    'x-client-id': value('CASHFREE_CLIENT_ID'),
    'x-client-secret': value('CASHFREE_CLIENT_SECRET'),
    accept: 'application/json',
  };
  // The check sends what a real session sends: the signature when the key
  // parsed, so an answer about the address whitelist is not caused by a missing
  // header.
  if (cashfreeKey !== null) {
    // eslint-disable-next-line no-restricted-syntax -- the vendor's five-minute signature window
    const timestamp = Math.floor(Date.now() / 1000);
    headers['x-cf-signature'] = publicEncrypt(
      { key: cashfreeKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
      Buffer.from(`${value('CASHFREE_CLIENT_ID')}.${timestamp}`, 'utf8'),
    ).toString('base64');
    headers['x-api-version'] = '2022-09-13';
  }
  const result = await send(`${host}/digilocker?verification_id=key-check`, { headers });
  const text = firstLine(result.text);
  const signed = cashfreeKey !== null ? 'signed' : 'unsigned';
  let state = 'ok';
  let detail = `${environment} host answered HTTP ${result.status} to a ${signed} read`;
  if (result.status === 401) {
    state = 'failed';
    detail = `credentials refused (HTTP 401): ${text}`;
  } else if (/belongs to test environment/i.test(result.text)) {
    state = 'failed';
    detail = `CASHFREE_ENVIRONMENT=${environment} but the secret is a sandbox one; use sandbox`;
  } else if (result.status === 403 && /ip not whitelist/i.test(result.text)) {
    state = 'failed';
    // A refusal for the address is never a key problem: IP whitelisting is
    // mandatory in sandbox and production, and the Public Key signature is an
    // added check, not a replacement. Name the whitelist first so nobody
    // regenerates a key that was already right.
    detail =
      cashfreeKey !== null
        ? 'the key parsed and the call was signed, but this address is not whitelisted: IP whitelisting is mandatory in sandbox and production, and the Public Key signature is an added check, not a replacement. Add this public IPv4 address under IP Whitelist in the Secure ID dashboard (Developers, then Two-Factor Authentication), and confirm Public Key is the active method — the Switch Method button changes it'
        : 'credentials accepted, but this address is not whitelisted: IP whitelisting is mandatory in sandbox and production, and CASHFREE_2FA_PUBLIC_KEY only adds a signature on top of it. Add this public IPv4 address under IP Whitelist in the Secure ID dashboard';
  } else if (result.status === 0) {
    state = 'failed';
    detail = text;
  }
  record('CASHFREE_CLIENT_ID / SECRET', state, detail);
} else {
  record('CASHFREE_CLIENT_ID / SECRET', 'check', 'not set, identity verification rejects');
}

// The 2FA key adds a signature on top of the mandatory IP whitelist; it is not a
// replacement for it. `off` still needs the calling address whitelisted.
record(
  'CASHFREE_2FA_PUBLIC_KEY',
  cashfreeKey !== null ? 'ok' : isSet('CASHFREE_2FA_PUBLIC_KEY') ? 'failed' : 'check',
  cashfreeKey !== null
    ? 'parsed, so every Secure ID call is signed'
    : isSet('CASHFREE_2FA_PUBLIC_KEY')
      ? 'set but does not parse as a public key; the vendor will reject every call'
      : 'not set, so calls are not signed; this host must still be whitelisted',
);

// --- MSG91 (one-time codes, by SMS and by email) ----------------------------
// Listing email templates is a read on the account, and it is the one MSG91
// route that answers a bad authkey with a refusal rather than a success-shaped
// error. Both keys are MSG91 authkeys on the same account; each is asked
// separately because one can be revoked without the other.
for (const [name, label] of [
  ['SMS_PROVIDER_API_KEY', 'MSG91 SMS authkey'],
  ['EMAIL_PROVIDER_API_KEY', 'MSG91 email authkey'],
]) {
  if (!isSet(name)) {
    record(label, 'check', `not set (${name})`);
    continue;
  }
  const result = await send('https://control.msg91.com/api/v5/email/templates', {
    headers: { authkey: value(name), accept: 'application/json' },
  });
  record(
    label,
    result.status === 200 ? 'ok' : 'failed',
    result.status === 200
      ? 'accepted (HTTP 200)'
      : `HTTP ${result.status}: ${firstLine(result.text)}`,
  );
}

// --- Firebase Cloud Messaging (push) ---------------------------------------
// Asking Google for a token is the whole proof: it signs a JWT with the service
// account's private key, and Google answers only when the account is real, the
// key matches and the account still holds the messaging scope. No notification
// is sent, so no device can receive anything from this check.
async function googleToken(json, scope) {
  let account;
  try {
    account = JSON.parse(json);
  } catch {
    return { ok: false, detail: 'the service account JSON does not parse' };
  }
  if (typeof account?.client_email !== 'string' || typeof account?.private_key !== 'string') {
    return { ok: false, detail: 'the JSON is missing client_email or private_key' };
  }
  const now = Math.floor(Date.now() / 1000);
  const claim = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url({
    iss: account.client_email,
    scope,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  let assertion;
  try {
    const signer = createSign('RSA-SHA256');
    signer.update(claim);
    assertion = `${claim}.${signer.sign(account.private_key).toString('base64url')}`;
  } catch {
    return { ok: false, detail: 'the private key cannot sign' };
  }
  const result = await send('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  return result.status === 200
    ? { ok: true, detail: 'Google issued a token (HTTP 200)' }
    : { ok: false, detail: `HTTP ${result.status}: ${firstLine(result.text)}` };
}

if (isSet('FCM_SERVICE_ACCOUNT_JSON')) {
  const outcome = await googleToken(
    value('FCM_SERVICE_ACCOUNT_JSON'),
    'https://www.googleapis.com/auth/firebase.messaging',
  );
  record('FCM_SERVICE_ACCOUNT_JSON', outcome.ok ? 'ok' : 'failed', outcome.detail);
} else {
  record('FCM_SERVICE_ACCOUNT_JSON', 'check', 'not set, notifications are not pushed');
}

// --- Google Play Billing (only when this build sells through Play) ----------
if (isSet('PLAY_SERVICE_ACCOUNT_JSON')) {
  const outcome = await googleToken(
    value('PLAY_SERVICE_ACCOUNT_JSON'),
    'https://www.googleapis.com/auth/androidpublisher',
  );
  record('PLAY_SERVICE_ACCOUNT_JSON', outcome.ok ? 'ok' : 'failed', outcome.detail);
} else if (value('BILLING_PROVIDER') === 'PLAY') {
  record('PLAY_SERVICE_ACCOUNT_JSON', 'failed', 'BILLING_PROVIDER=PLAY but the account is empty');
} else {
  record('PLAY_SERVICE_ACCOUNT_JSON', 'check', 'not set; this build does not sell through Play');
}

// --- Object storage (Cloudflare R2, or MinIO locally) ----------------------
// A bucket read proves the key pair, the bucket name and the endpoint together,
// which is the combination a photo upload depends on. It creates nothing.
if (isSet('S3_ACCESS_KEY') && isSet('S3_SECRET_KEY') && isSet('S3_ENDPOINT')) {
  const require = createRequire(resolve(root, 'apps/api/package.json'));
  const { S3Client, HeadBucketCommand } = require('@aws-sdk/client-s3');
  try {
    const client = new S3Client({
      endpoint: value('S3_ENDPOINT'),
      region: value('S3_REGION') || 'auto',
      forcePathStyle: value('S3_FORCE_PATH_STYLE') !== 'false',
      credentials: { accessKeyId: value('S3_ACCESS_KEY'), secretAccessKey: value('S3_SECRET_KEY') },
    });
    await client.send(new HeadBucketCommand({ Bucket: value('S3_BUCKET') }));
    record('S3_ACCESS_KEY / SECRET_KEY', 'ok', `bucket "${value('S3_BUCKET')}" answers`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    record('S3_ACCESS_KEY / SECRET_KEY', 'failed', firstLine(message));
  }
} else {
  record('S3_ACCESS_KEY / SECRET_KEY', 'check', 'not set, uploads cannot be signed');
}

// --- Report -----------------------------------------------------------------
const failed = results.filter((result) => result.state === 'failed');

if (asJson) {
  console.log(
    JSON.stringify(
      {
        envFile: envLoaded ? '.env' : null,
        ok: failed.length === 0,
        results,
      },
      null,
      2,
    ),
  );
} else {
  console.log(`Provider key check (${envLoaded ? 'values from .env' : 'environment only'})`);
  const width = Math.max(...results.map((result) => result.name.length));
  const mark = (state) => ({ ok: 'ok     ', failed: 'FAILED ', check: 'check  ' })[state];
  for (const result of results) {
    console.log(`  ${mark(result.state)} ${result.name.padEnd(width)}  ${result.detail}`);
  }
  console.log(
    failed.length === 0
      ? `\nNo credential was refused. ${results.length - failed.length} of ${results.length} answered.`
      : `\n${failed.length} of ${results.length} credentials were refused: ${failed
          .map((result) => result.name)
          .join(', ')}`,
  );
}

process.exit(failed.length === 0 ? 0 : 1);
