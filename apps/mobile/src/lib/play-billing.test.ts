/**
 * Play Billing on the device.
 *
 * The three things checked here are the ones that only go wrong around Google's
 * sheet, where the app cannot see what happens: a purchase left behind by an
 * interrupted attempt, a wait with no answer at all, and an acknowledgement
 * that fails after the server has already committed the entitlement.
 *
 * The flow is called with a stand-in client rather than `purchaseWithPlay`,
 * because `expo-iap` is native code a Jest process cannot load (its dynamic
 * import needs an ESM runner). Everything below the client is the shipped
 * behaviour.
 */

import { runPlayPurchase } from './play-billing';

type Purchase = {
  productId: string;
  purchaseToken?: string;
  purchaseState: 'purchased' | 'pending' | 'unknown';
  isAcknowledgedAndroid?: boolean;
};
type UpdatedListener = (purchase: Purchase) => void;
type ErrorListener = (error: { code: string; message: string }) => void;

const listeners: { updated: UpdatedListener[]; errors: ErrorListener[] } = {
  updated: [],
  errors: [],
};

const mockIap = {
  ErrorCode: { UserCancelled: 'UserCancelled' },
  initConnection: jest.fn(async () => true),
  endConnection: jest.fn(async () => true),
  fetchProducts: jest.fn(async () => [{ id: 'unlock_below_2cr' }]),
  getAvailablePurchases: jest.fn(async (): Promise<Purchase[]> => []),
  requestPurchase: jest.fn(async () => undefined),
  finishTransaction: jest.fn(async () => true),
  purchaseUpdatedListener: jest.fn((listener: UpdatedListener) => {
    listeners.updated.push(listener);
    return { remove: () => undefined };
  }),
  purchaseErrorListener: jest.fn((listener: ErrorListener) => {
    listeners.errors.push(listener);
    return { remove: () => undefined };
  }),
};

/** The client as the flow sees it; the shape is what the module reads. */
const iap = mockIap as unknown as Parameters<typeof runPlayPurchase>[0];

const PRODUCT = 'unlock_below_2cr';

/** Fire Google's event for the listener the flow just registered. */
function fireUpdated(purchase: Purchase): void {
  const listener = listeners.updated[listeners.updated.length - 1];
  if (!listener) throw new Error('the flow registered no purchase listener');
  listener(purchase);
}

function fireError(error: { code: string; message: string }): void {
  const listener = listeners.errors[listeners.errors.length - 1];
  if (!listener) throw new Error('the flow registered no error listener');
  listener(error);
}

/** Let the awaits inside the flow run until the sheet is requested. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('runPlayPurchase', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    listeners.updated = [];
    listeners.errors = [];
    mockIap.getAvailablePurchases.mockImplementation(async () => []);
    mockIap.requestPurchase.mockImplementation(async () => undefined);
    mockIap.finishTransaction.mockImplementation(async () => true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('resumes an unacknowledged purchase instead of charging again', async () => {
    // The app died between Google's sheet and the server: Play still owns the
    // purchase, unacknowledged, and the API has never seen it.
    mockIap.getAvailablePurchases.mockImplementation(async () => [
      {
        productId: PRODUCT,
        purchaseToken: 'token_old',
        purchaseState: 'purchased',
        isAcknowledgedAndroid: false,
      },
    ]);
    const verify = jest.fn(async () => undefined);

    const outcome = await runPlayPurchase(iap, { productId: PRODUCT, verify });

    expect(outcome).toEqual({ status: 'purchased' });
    expect(verify).toHaveBeenCalledWith({ productId: PRODUCT, purchaseToken: 'token_old' });
    // No second sheet: the member already paid for this product.
    expect(mockIap.requestPurchase).not.toHaveBeenCalled();
    expect(mockIap.finishTransaction).toHaveBeenCalledTimes(1);
  });

  it('leaves an acknowledged purchase alone, since the server settled it', async () => {
    // Acknowledged means this app already confirmed it; verifying the token
    // again would be refused as a purchase applied to a second payment.
    mockIap.getAvailablePurchases.mockImplementation(async () => [
      {
        productId: PRODUCT,
        purchaseToken: 'token_done',
        purchaseState: 'purchased',
        isAcknowledgedAndroid: true,
      },
    ]);
    mockIap.requestPurchase.mockImplementation(async () => {
      setTimeout(() => {
        fireUpdated({ productId: PRODUCT, purchaseToken: 'token_new', purchaseState: 'purchased' });
      }, 0);
    });
    const verify = jest.fn(async () => undefined);

    const outcome = await runPlayPurchase(iap, { productId: PRODUCT, verify });

    expect(outcome).toEqual({ status: 'purchased' });
    expect(verify).toHaveBeenCalledWith({ productId: PRODUCT, purchaseToken: 'token_new' });
    expect(mockIap.requestPurchase).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge a purchase Play reports as pending', async () => {
    mockIap.requestPurchase.mockImplementation(async () => {
      setTimeout(() => {
        fireUpdated({ productId: PRODUCT, purchaseToken: 'token_1', purchaseState: 'pending' });
      }, 0);
    });
    const verify = jest.fn(async () => undefined);
    jest.useFakeTimers();

    const outcome = runPlayPurchase(iap, { productId: PRODUCT, verify });
    await settle();
    jest.advanceTimersByTime(3 * 60_000);

    await expect(outcome).resolves.toEqual({ status: 'pending' });
    expect(verify).not.toHaveBeenCalled();
    expect(mockIap.finishTransaction).not.toHaveBeenCalled();
  });

  it('gives the sheet a bound, and says a charge will be resumed', async () => {
    const verify = jest.fn(async () => undefined);
    jest.useFakeTimers();

    const outcome = runPlayPurchase(iap, { productId: PRODUCT, verify });
    await settle();
    jest.advanceTimersByTime(3 * 60_000);

    await expect(outcome).rejects.toThrow(/did not finish the purchase/);
    expect(verify).not.toHaveBeenCalled();
  });

  it('keeps the purchase when the device cannot acknowledge it', async () => {
    // The API has already acknowledged, so a failure here must not report a
    // payment that did happen as failed.
    mockIap.requestPurchase.mockImplementation(async () => {
      setTimeout(() => {
        fireUpdated({ productId: PRODUCT, purchaseToken: 'token_1', purchaseState: 'purchased' });
      }, 0);
    });
    mockIap.finishTransaction.mockImplementation(async () => {
      throw new Error('store unavailable');
    });
    const verify = jest.fn(async () => undefined);

    const outcome = await runPlayPurchase(iap, { productId: PRODUCT, verify });

    expect(outcome).toEqual({ status: 'purchased' });
    expect(verify).toHaveBeenCalledWith({ productId: PRODUCT, purchaseToken: 'token_1' });
  });

  it('reports a closed sheet as cancelled, without verifying anything', async () => {
    mockIap.requestPurchase.mockImplementation(async () => {
      setTimeout(() => {
        fireError({ code: 'UserCancelled', message: 'cancelled' });
      }, 0);
    });
    const verify = jest.fn(async () => undefined);

    const outcome = await runPlayPurchase(iap, { productId: PRODUCT, verify });

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(verify).not.toHaveBeenCalled();
  });
});
