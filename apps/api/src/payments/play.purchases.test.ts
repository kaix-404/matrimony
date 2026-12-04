/**
 * Play purchase reads.
 *
 * Two things here are worth testing rather than trusting. The price conversion,
 * because micros to paise is a hundredfold mistake in either direction — one
 * overcharges a member, the other grants an unlock for a tenth of the money. And
 * the distinction between "Google refused this token" and "Google did not
 * answer", because the first is a refusal to show the app and the second is a
 * retry; conflating them either hides a fake purchase or asks a member to give up
 * on a purchase they really made.
 */

import { generateKeyPairSync } from 'node:crypto';
import { PlayPurchasesClient, PlayPurchaseRejected, parsePurchase } from './play.purchases';

/**
 * A real key pair, because the client really signs: the assertion is built on
 * `node:crypto` before the request goes out, and a fake PEM would fail inside
 * the signer rather than at the boundary the test is exercising. Generated once
 * for the file — it is a throwaway that never leaves the process.
 */
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  client_email: 'play-reader@project.iam.gserviceaccount.com',
  private_key: privateKey,
});

const TOKEN_LOG = [
  { access_token: 'access-1', expires_in: 3600 },
  {
    kind: 'androidpublisher#productPurchase',
    purchaseTimeMillis: '1790000000000',
    purchaseState: 0,
    consumptionState: 0,
    orderId: 'GPA.1234-5678-9012-34567',
    acknowledgementState: 0,
    purchaseType: 0,
    priceAmountMicros: '17700000',
    priceCurrencyCode: 'INR',
    quantity: 1,
  },
];

describe('parsePurchase', () => {
  it('converts the price from micros to paise', () => {
    const purchase = parsePurchase(TOKEN_LOG[1], 'unlock_below_2cr', 'token_1');

    // 17,700,000 micros is ₹17.70, which is 1770 paise. Treating micros as paise
    // would charge a hundred times the price, and treating paise as rupees would
    // grant the purchase for a hundredth of it.
    expect(purchase.amountMinor).toBe(1770);
    expect(purchase.currency).toBe('INR');
    expect(purchase.orderId).toBe('GPA.1234-5678-9012-34567');
    expect(purchase.purchaseState).toBe(0);
    expect(purchase.acknowledgementState).toBe(0);
  });

  it('leaves the amount absent when the price is not a whole paisa', () => {
    // A price the snapshot cannot equal must fail the amount check, not round
    // into passing it.
    const purchase = parsePurchase(
      { ...TOKEN_LOG[1], priceAmountMicros: '17700001' },
      'p',
      'token_1',
    );

    expect(purchase.amountMinor).toBeUndefined();
  });

  it('refuses an object with no purchaseState', () => {
    // The state is the one field whose absence leaves nothing to decide on.
    expect(() => parsePurchase({ orderId: 'GPA.1' }, 'p', 't')).toThrow(PlayPurchaseRejected);
    expect(() => parsePurchase(null, 'p', 't')).toThrow(PlayPurchaseRejected);
  });

  it('reads the counters Play sends as strings', () => {
    const purchase = parsePurchase(
      { ...TOKEN_LOG[1], quantity: '3', acknowledgementState: '1' },
      'p',
      't',
    );

    expect(purchase.quantity).toBe(3);
    expect(purchase.acknowledgementState).toBe(1);
  });
});

describe('PlayPurchasesClient', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function client() {
    return new PlayPurchasesClient({
      serviceAccountJson: SERVICE_ACCOUNT,
      packageName: 'com.example.matrimony',
      tokenUrl: 'https://token.test/token',
      baseUrl: 'https://play.test',
    });
  }

  it('stays unconfigured without a package name', () => {
    // A service account alone cannot address an application, so this is the
    // same as having no credential: checkout must refuse rather than guess.
    const missing = new PlayPurchasesClient({
      serviceAccountJson: SERVICE_ACCOUNT,
      packageName: '',
    });

    expect(missing.configured).toBe(false);
  });

  it('exchanges the assertion for a token and reads the purchase', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const body = calls.length === 1 ? TOKEN_LOG[0] : TOKEN_LOG[1];
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;

    const purchase = await client().getPurchase('unlock_below_2cr', 'token_abc');

    expect(calls[0].url).toBe('https://token.test/token');
    expect(calls[1].url).toBe(
      'https://play.test/androidpublisher/v3/applications/com.example.matrimony' +
        '/purchases/products/unlock_below_2cr/tokens/token_abc',
    );
    expect(calls[1].init?.headers).toMatchObject({ authorization: 'Bearer access-1' });
    expect(purchase.amountMinor).toBe(1770);
  });

  it('reports a refused token separately from an outage', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('token.test')) {
        return new Response(JSON.stringify(TOKEN_LOG[0]), { status: 200 });
      }
      return new Response('{"error":{"code":404}}', { status: 404 });
    }) as unknown as typeof fetch;

    await expect(client().getPurchase('p', 'made-up')).rejects.toBeInstanceOf(PlayPurchaseRejected);
  });

  it('raises, rather than refusing, when Play is unreachable', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('token.test')) {
        return new Response(JSON.stringify(TOKEN_LOG[0]), { status: 200 });
      }
      return new Response('upstream unavailable', { status: 503 });
    }) as unknown as typeof fetch;

    const failure = client().getPurchase('p', 'token_abc');
    await expect(failure).rejects.toThrow(/HTTP 503/);
    // A retry is the right answer here, so it must not look like a refusal.
    await expect(failure).rejects.not.toBeInstanceOf(PlayPurchaseRejected);
  });

  it('treats an already-acknowledged purchase as acknowledged', async () => {
    // Play answers 400 for the state we were asking for, which is success. Its
    // own sentence has "been" in it, so a match that only looked for "already
    // acknowledged" logged the retry as a failure and made Play's refund clock
    // look unstopped.
    for (const message of [
      'The purchase has already been acknowledged.',
      'The product purchase is already acknowledged.',
    ]) {
      global.fetch = jest.fn(async (url: string) => {
        if (String(url).includes('token.test')) {
          return new Response(JSON.stringify(TOKEN_LOG[0]), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message } }), { status: 400 });
      }) as unknown as typeof fetch;

      await expect(client().acknowledge('p', 'token_abc')).resolves.toBeUndefined();
    }
  });
});
