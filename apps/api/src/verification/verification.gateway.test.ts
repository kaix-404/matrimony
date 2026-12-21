import { constants, createHmac, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ProxyAgent } from 'undici';
import { CashfreeVerificationGateway } from './verification.gateway';

/**
 * Cashfree Secure ID.
 *
 * The gateway is the one place the platform talks to the KYC vendor, so its
 * contract is pinned here against a stubbed `fetch` and a hand-computed
 * signature: the request it builds, and the two ways a callback can arrive
 * without ever having been signed by Cashfree.
 */

const originalFetch = globalThis.fetch;

function setFetch(fn: unknown): void {
  (globalThis as unknown as { fetch: unknown }).fetch = fn;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async (): Promise<string> => JSON.stringify(body),
  } as unknown as Response;
}

function gateway(
  overrides: {
    id?: string;
    secret?: string;
    env?: 'sandbox' | 'production';
    key?: string;
    proxy?: string;
  } = {},
) {
  return new CashfreeVerificationGateway(
    overrides.id ?? 'client-id',
    overrides.secret ?? 'client-secret',
    overrides.env ?? 'sandbox',
    overrides.key ?? '',
    overrides.proxy ?? '',
  );
}

function sign(rawBody: string, timestamp: string, secret = 'client-secret'): string {
  return createHmac('sha256', secret).update(`${timestamp}${rawBody}`).digest('base64');
}

afterEach(() => {
  setFetch(originalFetch);
});

describe('CashfreeVerificationGateway.createDigiLockerSession', () => {
  it('requests an Aadhaar-only DigiLocker link under our verification id', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({
        verification_id: 'i1',
        reference_id: 12345,
        url: 'https://verification-test.cashfree.com/dgl/h7562ci7us0',
        status: 'PENDING',
      }),
    );
    setFetch(fetchMock);

    const session = await gateway().createDigiLockerSession({ verificationId: 'i1' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://sandbox.cashfree.com/verification/digilocker');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-client-id']).toBe('client-id');
    expect(headers['x-client-secret']).toBe('client-secret');
    expect(JSON.parse(init.body as string)).toEqual({
      verification_id: 'i1',
      document_requested: ['AADHAAR'],
      user_flow: 'signin',
    });
    expect(session.providerReference).toBe('12345');
    expect(session.url).toBe('https://verification-test.cashfree.com/dgl/h7562ci7us0');
  });

  it('expires the URL ten minutes out, as the vendor documents', async () => {
    setFetch(async () => jsonResponse({ reference_id: 1, url: 'https://example.test/dgl/x' }));

    const before = Date.now();
    const session = await gateway().createDigiLockerSession({ verificationId: 'i1' });
    const after = Date.now();

    // Bounded on both sides: the lifetime is measured from the call, so it can
    // never be shorter than nine minutes nor longer than ten minutes after it.
    expect(session.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 9 * 60_000);
    expect(session.expiresAt.getTime()).toBeLessThanOrEqual(after + 10 * 60_000);
  });

  it('uses the production host in production', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway({ env: 'production' }).createDigiLockerSession({ verificationId: 'i1' });

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.cashfree.com/verification/digilocker');
  });

  it('refuses to invent a session when the vendor returns no URL', async () => {
    setFetch(async () => jsonResponse({ reference_id: 1, status: 'PENDING' }));

    await expect(gateway().createDigiLockerSession({ verificationId: 'i1' })).rejects.toThrow(
      /no consent URL/,
    );
  });

  it('surfaces a rejected request with the vendor diagnostic in the message', async () => {
    setFetch(async () =>
      jsonResponse({ code: 'x-client-secret_value_invalid', message: 'bad secret' }, 401),
    );

    await expect(gateway().createDigiLockerSession({ verificationId: 'i1' })).rejects.toThrow(
      /HTTP 401/,
    );
  });

  it('fails closed instead of calling the vendor when it is not configured', async () => {
    const fetchMock = jest.fn();
    setFetch(fetchMock);

    await expect(
      gateway({ secret: '' }).createDigiLockerSession({ verificationId: 'i1' }),
    ).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('CashfreeVerificationGateway.verifyWebhookSignature', () => {
  const body = '{"event_type":"DIGILOCKER_VERIFICATION_SUCCESS","data":{}}';

  it('accepts the HMAC Cashfree would send over timestamp + raw body', () => {
    const timestamp = '1746427759733';

    expect(gateway().verifyWebhookSignature(body, sign(body, timestamp), timestamp)).toBe(true);
  });

  it('rejects a signature computed without the timestamp, which is the easy mistake', () => {
    const timestamp = '1746427759733';
    const wrong = createHmac('sha256', 'client-secret').update(body).digest('base64');

    expect(gateway().verifyWebhookSignature(body, wrong, timestamp)).toBe(false);
  });

  it('rejects a body that was altered after signing', () => {
    const timestamp = '1746427759733';
    const signature = sign(body, timestamp);

    expect(gateway().verifyWebhookSignature(`${body} `, signature, timestamp)).toBe(false);
  });

  it('rejects a missing signature or timestamp without throwing', () => {
    expect(gateway().verifyWebhookSignature(body, undefined, '1746427759733')).toBe(false);
    expect(gateway().verifyWebhookSignature(body, 'abc=', undefined)).toBe(false);
  });

  it('rejects an empty body even when a matching signature is presented', () => {
    const timestamp = '1746427759733';

    expect(gateway().verifyWebhookSignature('', sign('', timestamp), timestamp)).toBe(false);
  });

  it('rejects everything when the client secret is empty', () => {
    const timestamp = '1746427759733';

    expect(
      gateway({ secret: '' }).verifyWebhookSignature(body, sign(body, timestamp), timestamp),
    ).toBe(false);
  });
});

describe('CashfreeVerificationGateway 2FA request signatures', () => {
  // The pair is generated here the way Cashfree generates it on their side:
  // the public half goes into the environment, and only this test holds what
  // decrypts the signature, standing in for the vendor.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  function decrypt(signature: string): string {
    return privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
      Buffer.from(signature, 'base64'),
    ).toString('utf8');
  }

  it('signs every Secure ID call with the client id and a current timestamp', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({
        reference_id: 1,
        url: 'https://verification-test.cashfree.com/dgl/x',
        status: 'PENDING',
      }),
    );
    setFetch(fetchMock);
    const before = Math.floor(Date.now() / 1000);

    await gateway({ key: publicKey }).createDigiLockerSession({ verificationId: 'i1' });
    await gateway({ key: publicKey }).fetchDigiLockerStatus({ verificationId: 'i1' });

    expect(gateway({ key: publicKey }).twoFactorSigning).toBe('parsed');

    const after = Math.floor(Date.now() / 1000);
    // Both calls: the signature is not only on the one that creates the
    // session, which is where a header added in a single place would show.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls as unknown as [string, RequestInit][]) {
      const headers = call[1].headers as Record<string, string>;
      expect(headers['x-api-version']).toBe('2022-09-13');
      const plain = decrypt(headers['x-cf-signature']);
      expect(plain).toMatch(/^client-id\.\d+$/);
      const seconds = Number(plain.split('.')[1]);
      // Five minutes is the whole lifetime, so a timestamp that is off by a
      // minute is still a bug a real call would never exercise.
      expect(seconds).toBeGreaterThanOrEqual(before);
      expect(seconds).toBeLessThanOrEqual(after);
    }
  });

  it('accepts the key pasted as one line with escaped newlines', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway({ key: publicKey.replace(/\n/g, '\\n') }).createDigiLockerSession({
      verificationId: 'i1',
    });

    const headers = fetchMock.mock.calls[0][1] as unknown as RequestInit;
    const signature = (headers.headers as Record<string, string>)['x-cf-signature'];
    expect(decrypt(signature)).toMatch(/^client-id\.\d+$/);
  });

  it('accepts the key stored Base64-encoded, as a copied secret file arrives', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway({
      key: Buffer.from(publicKey, 'utf8').toString('base64'),
    }).createDigiLockerSession({ verificationId: 'i1' });

    const init = fetchMock.mock.calls[0][1] as unknown as RequestInit;
    const signature = (init.headers as Record<string, string>)['x-cf-signature'];
    expect(decrypt(signature)).toMatch(/^client-id\.\d+$/);
  });

  it('accepts the bare Base64 public key the sandbox dashboard shows', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);
    // What the dashboard gives: the DER body in Base64, no PEM header lines.
    const body = publicKey.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
    expect(Buffer.from(body, 'base64').toString('utf8')).not.toContain('BEGIN');

    await gateway({ key: body }).createDigiLockerSession({ verificationId: 'i1' });

    const init = fetchMock.mock.calls[0][1] as unknown as RequestInit;
    const signature = (init.headers as Record<string, string>)['x-cf-signature'];
    expect(decrypt(signature)).toMatch(/^client-id\.\d+$/);
    expect(gateway({ key: body }).twoFactorSigning).toBe('parsed');
  });

  it('sends no signature when no key is configured, which is the whitelisted case', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway().createDigiLockerSession({ verificationId: 'i1' });

    const init = fetchMock.mock.calls[0][1] as unknown as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers['x-cf-signature']).toBeUndefined();
    expect(headers['x-api-version']).toBeUndefined();
    expect(headers['x-client-secret']).toBe('client-secret');
    // No key is the whitelisted deployment, not a broken one: readiness has to
    // be able to say so, or it reports it as needing attention forever.
    expect(gateway().twoFactorSigning).toBe('off');
  });

  it('does not fail a call over a key that does not parse', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await expect(
      gateway({ key: 'not a key' }).createDigiLockerSession({ verificationId: 'i1' }),
    ).resolves.toBeDefined();

    const init = fetchMock.mock.calls[0][1] as unknown as RequestInit;
    expect((init.headers as Record<string, string>)['x-cf-signature']).toBeUndefined();
    // Set but unreadable is its own state: "no key" would tell the operator
    // nothing is wrong when the vendor rejects every call.
    expect(gateway({ key: 'not a key' }).twoFactorSigning).toBe('unusable');
  });
});

describe('CashfreeVerificationGateway.fetchDigiLockerStatus', () => {
  it('reads the session by our verification id, with the client credentials', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ verification_id: 'i1', status: 'AUTHENTICATED', user_details: {} }),
    );
    setFetch(fetchMock);

    await gateway().fetchDigiLockerStatus({ verificationId: 'i1', providerReference: '12345' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://sandbox.cashfree.com/verification/digilocker?verification_id=i1');
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-client-id']).toBe('client-id');
    expect(headers['x-client-secret']).toBe('client-secret');
  });

  it('carries the supplier status and the name on the document', async () => {
    setFetch(async () =>
      jsonResponse({
        verification_id: 'i1',
        status: 'authenticated',
        user_details: { name: 'Asha R', dob: '01-02-1990' },
      }),
    );

    const status = await gateway().fetchDigiLockerStatus({ verificationId: 'i1' });

    // Upper-cased so the service's mapping is a vocabulary check, not a
    // case-sensitivity accident that turns a pass into a pending row.
    expect(status).toEqual({
      status: 'AUTHENTICATED',
      userDetails: { name: 'Asha R', dob: '01-02-1990' },
    });
  });

  it('surfaces a refusal with the supplier diagnostic, which names an unwhitelisted IP', async () => {
    setFetch(async () =>
      jsonResponse({ message: 'IP not allowed. Please whitelist your IP' }, 403),
    );

    await expect(gateway().fetchDigiLockerStatus({ verificationId: 'i1' })).rejects.toThrow(
      /HTTP 403/,
    );
  });

  it('refuses to interpret a body with no status rather than guess at one', async () => {
    setFetch(async () => jsonResponse({ verification_id: 'i1' }));

    await expect(gateway().fetchDigiLockerStatus({ verificationId: 'i1' })).rejects.toThrow(
      /no status/,
    );
  });

  it('fails closed without calling the supplier when it is not configured', async () => {
    const fetchMock = jest.fn();
    setFetch(fetchMock);

    await expect(
      gateway({ secret: '' }).fetchDigiLockerStatus({ verificationId: 'i1' }),
    ).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('CashfreeVerificationGateway proxy routing', () => {
  it('routes every Secure ID call through the proxy when one is configured', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const fetchMock = jest.fn(async (url: string) =>
      url.includes('?')
        ? jsonResponse({ status: 'PENDING', user_details: {} })
        : jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    const client = gateway({ proxy: 'http://user:pass@proxy.test:8080' });
    await client.createDigiLockerSession({ verificationId: 'i1' });
    await client.fetchDigiLockerStatus({ verificationId: 'i1', providerReference: '1' });

    // The gateway picked the proxy at construction, and never logs its URL:
    // the URL can hold a username and password.
    expect(log).toHaveBeenCalledWith('Cashfree Secure ID calls go through CASHFREE_PROXY_URL.');
    expect(JSON.stringify(log.mock.calls)).not.toContain('user:pass');
    log.mockRestore();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls as unknown as [string, { dispatcher?: unknown }][]) {
      expect(call[1].dispatcher).toBeInstanceOf(ProxyAgent);
    }
  });

  it('calls Cashfree direct when no proxy is configured', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway().createDigiLockerSession({ verificationId: 'i1' });

    const init = fetchMock.mock.calls[0][1] as unknown as { dispatcher?: unknown };
    expect(init.dispatcher).toBeUndefined();
  });

  it('falls back to a direct call when the proxy URL is not usable', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchMock = jest.fn(async () =>
      jsonResponse({ reference_id: 1, url: 'https://x.test/u' }),
    );
    setFetch(fetchMock);

    await gateway({ proxy: 'not a url' }).createDigiLockerSession({ verificationId: 'i1' });

    expect(error).toHaveBeenCalledWith(
      'CASHFREE_PROXY_URL is not a usable http(s) proxy URL — Cashfree calls will go direct.',
    );
    error.mockRestore();
    const init = fetchMock.mock.calls[0][1] as unknown as { dispatcher?: unknown };
    expect(init.dispatcher).toBeUndefined();
  });
});
