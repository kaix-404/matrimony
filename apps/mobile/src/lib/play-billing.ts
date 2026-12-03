import { Platform } from 'react-native';
import type { Purchase } from 'expo-iap';

/**
 * Google Play Billing, as far as this app needs it.
 *
 * A Play purchase is started by Google's own sheet and confirmed by the server:
 * the app buys, then hands the purchase token to `POST /payments/play/verify`,
 * where it is read back from the Play Developer API before anything is granted.
 * That order matters — the purchase is acknowledged locally only *after* the
 * server has accepted it, because an acknowledgement is what stops Play
 * refunding. A purchase the server refuses is therefore left unacknowledged, and
 * Google takes the money back instead of the app keeping an entitlement the API
 * never recorded.
 *
 * The module is imported lazily. It ships native Android code with no web
 * implementation, and this file is bundled for the web build too; importing it
 * at the top of the file would evaluate it in a browser, where it cannot exist.
 */

export type PlayPurchaseOutcome =
  { status: 'purchased' } | { status: 'cancelled' } | { status: 'unavailable'; reason: string };

type Billing = typeof import('expo-iap');

let billing: Billing | null = null;

async function loadBilling(): Promise<Billing> {
  if (!billing) billing = await import('expo-iap');
  return billing;
}

/** Play Billing exists only in the Android build; the web build has no store. */
export function playBillingAvailable(): boolean {
  return Platform.OS === 'android';
}

export interface PlayPurchaseRequest {
  /** The in-app product the server named for this order. */
  productId: string;
  /**
   * A stable, non-identifying id for the buyer, which Play stores with the
   * purchase so a refund or a dispute can be traced to an account.
   */
  accountId?: string;
  /**
   * Called with the token before the purchase is acknowledged. Throwing here —
   * because the server refused the purchase or could not be reached — leaves the
   * purchase unacknowledged on purpose.
   */
  verify: (purchase: { productId: string; purchaseToken: string }) => Promise<void>;
}

/**
 * Run one purchase end to end: Google's sheet, the server's verdict, then
 * acknowledgement.
 *
 * Returns rather than throws for the two outcomes that are not failures — the
 * member closing the sheet, and a device that has no Play Store — because both
 * are answers the screen can word for itself. A real error is thrown.
 */
export async function purchaseWithPlay(input: PlayPurchaseRequest): Promise<PlayPurchaseOutcome> {
  if (!playBillingAvailable()) {
    return {
      status: 'unavailable',
      reason: 'Google Play billing is only available in the Android app from the Play Store.',
    };
  }

  const iap = await loadBilling();
  await iap.initConnection();

  try {
    // Asked for before the sheet opens so a product that does not exist in Play
    // says so, rather than opening a sheet Google cannot fill.
    const products = await iap.fetchProducts({ skus: [input.productId], type: 'in-app' });
    if (!Array.isArray(products) || products.length === 0) {
      return {
        status: 'unavailable',
        reason: 'This purchase is not available in Google Play yet.',
      };
    }

    const purchase = await collectPurchase(iap, input);
    if (!purchase) return { status: 'cancelled' };

    const purchaseToken = purchase.purchaseToken;
    if (!purchaseToken) {
      throw new Error('Google Play returned a purchase without a token.');
    }

    await input.verify({ productId: purchase.productId, purchaseToken });

    // The API acknowledges the same purchase through the Play Developer API; a
    // second acknowledgement is answered as success, so doing it here is what
    // makes the purchase final on the device as well as on the server.
    await iap.finishTransaction({ purchase, isConsumable: false });

    return { status: 'purchased' };
  } finally {
    // Ends the billing client, not the purchase. A failure above leaves the
    // purchase owned by the account, and Play re-delivers it on the next launch.
    await iap.endConnection();
  }
}

/**
 * Wait for the purchase Google's sheet produces.
 *
 * `requestPurchase` resolves with a purchase on some versions and with nothing
 * on others, so the listeners are the source of truth: they are what the library
 * documents, and they fire for a purchase that was completed while the app was
 * elsewhere. The first event for this product wins and both subscriptions are
 * removed, so a second update cannot resolve a promise that is already settled.
 */
function collectPurchase(iap: Billing, input: PlayPurchaseRequest): Promise<Purchase | null> {
  return new Promise<Purchase | null>((resolve, reject) => {
    let settled = false;

    const subscription = iap.purchaseUpdatedListener((purchase) => {
      if (purchase.productId !== input.productId) return;
      finish(() => resolve(purchase));
    });
    const failures = iap.purchaseErrorListener((error) => {
      if (error.code === iap.ErrorCode.UserCancelled) {
        finish(() => resolve(null));
        return;
      }
      finish(() => reject(new Error(error.message)));
    });

    function finish(complete: () => void): void {
      if (settled) return;
      settled = true;
      subscription.remove();
      failures.remove();
      complete();
    }

    void iap
      .requestPurchase({
        type: 'in-app',
        request: {
          google: {
            skus: [input.productId],
            ...(input.accountId ? { obfuscatedAccountId: input.accountId } : {}),
          },
        },
      })
      .catch((error: unknown) => {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      });
  });
}
