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
 * The sheet itself runs outside this process, so the flow is written to survive
 * being interrupted: a purchase left owned by the account is resumed instead of
 * being bought a second time (`resumeOwnedPurchase`), and the wait for Google's
 * answer is bounded rather than open-ended (`collectPurchase`).
 *
 * The module is imported lazily. It ships native Android code with no web
 * implementation, and this file is bundled for the web build too; importing it
 * at the top of the file would evaluate it in a browser, where it cannot exist.
 */

export type PlayPurchaseOutcome =
  | { status: 'purchased' }
  /** Google has the purchase but has not taken the money yet. */
  | { status: 'pending' }
  | { status: 'cancelled' }
  | { status: 'unavailable'; reason: string };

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
 * How long the sheet gets before the screen is given an answer.
 *
 * A sheet the system dismisses, or a payment method that never confirms,
 * produces no event at all. Without a bound the screen would sit on "Confirming
 * your payment" for as long as it is open, while the member can already see the
 * charge in their bank app — and every later attempt would be answered by Play
 * with "you already own this item" until the purchase is resumed.
 */
const PURCHASE_TIMEOUT_MS = 3 * 60_000;

/**
 * Run one purchase end to end: Google's sheet, the server's verdict, then
 * acknowledgement.
 *
 * Returns rather than throws for the outcomes that are not failures — the
 * member closing the sheet, a device with no Play Store, and a purchase Google
 * is still processing — because each is an answer the screen can word for
 * itself. A real error is thrown.
 */
export async function purchaseWithPlay(input: PlayPurchaseRequest): Promise<PlayPurchaseOutcome> {
  if (!playBillingAvailable()) {
    return {
      status: 'unavailable',
      reason: 'Google Play billing is only available in the Android app from the Play Store.',
    };
  }

  const iap = await loadBilling();
  return runPlayPurchase(iap, input);
}

/**
 * The flow itself, with the billing client already loaded.
 *
 * Separate from `purchaseWithPlay` because the native module cannot be loaded
 * in a test process at all: a dynamic import needs the test runner to be
 * started as ESM, which the app's Jest preset is not. The seam is the loaded
 * client, not the behaviour, so what the tests cover is the code that ships.
 */
export async function runPlayPurchase(
  iap: Billing,
  input: PlayPurchaseRequest,
): Promise<PlayPurchaseOutcome> {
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

    // Before the sheet, not after a second charge: a purchase left behind by an
    // interrupted attempt is resumed, so a member who has already paid is never
    // asked to pay for the same product again.
    if (await resumeOwnedPurchase(iap, input)) return { status: 'purchased' };

    const collected = await collectPurchase(iap, input);
    if (collected.kind === 'cancelled') return { status: 'cancelled' };
    if (collected.kind === 'pending') return { status: 'pending' };

    const purchase = collected.purchase;
    const purchaseToken = purchase.purchaseToken;
    if (!purchaseToken) {
      throw new Error('Google Play returned a purchase without a token.');
    }

    // The server is what grants: it reads the token back from Play and settles
    // the payment before anything is acknowledged.
    await input.verify({ productId: purchase.productId, purchaseToken });

    // After the verdict, and never allowed to undo it: the API has already
    // acknowledged through the Play Developer API, so a failure here is a retry
    // on the next launch rather than a payment that did not happen.
    await finishQuietly(iap, purchase);

    return { status: 'purchased' };
  } finally {
    // Ends the billing client, not the purchase. A failure above leaves the
    // purchase owned by the account, and Play re-delivers it on the next launch.
    await iap.endConnection();
  }
}

/**
 * Settle a purchase the app was interrupted before confirming.
 *
 * A crash, a force-quit or a dropped connection between Google's sheet and
 * `verify` leaves the purchase owned by the account and unacknowledged. Play
 * re-delivers that only to a purchase listener, which died with the process, so
 * without this the member sees a paid sheet, no unlock, and the next attempt
 * answered with "you already own this item".
 *
 * Only an *unacknowledged* purchase is resumed. The API acknowledges once it
 * has settled, so an acknowledged one is a purchase this app already confirmed,
 * and verifying it again would be answered with the conflict that protects one
 * purchase from being applied to a second payment.
 */
async function resumeOwnedPurchase(iap: Billing, input: PlayPurchaseRequest): Promise<boolean> {
  let owned: Purchase[];
  try {
    owned = await iap.getAvailablePurchases();
  } catch {
    // Not being able to read the store is not a reason to refuse a new
    // purchase: the sheet still works, and the recovery is retried next time.
    return false;
  }

  const interrupted = owned.find((purchase) => {
    // `isAcknowledgedAndroid` is on the Android purchase shape only; the
    // Android build is the only one that gets here.
    const android = purchase as Purchase & { isAcknowledgedAndroid?: boolean | null };
    return (
      purchase.productId === input.productId &&
      purchase.purchaseState === 'purchased' &&
      android.isAcknowledgedAndroid !== true
    );
  });

  if (!interrupted?.purchaseToken) return false;

  // A refusal is thrown: the purchase is real, so the screen must say that it
  // was not granted rather than open a second sheet.
  await input.verify({
    productId: interrupted.productId,
    purchaseToken: interrupted.purchaseToken,
  });
  await finishQuietly(iap, interrupted);
  return true;
}

/**
 * Acknowledge on the device, without letting a failure undo the purchase.
 *
 * The API has already acknowledged through the Play Developer API, so Play's
 * refund clock is stopped before this runs. A failure here is a retry — the next
 * launch resumes the purchase — and throwing would tell the member their payment
 * failed after the server had already granted the unlock.
 */
async function finishQuietly(iap: Billing, purchase: Purchase): Promise<void> {
  try {
    await iap.finishTransaction({ purchase, isConsumable: false });
  } catch {
    // Best effort, as above: the entitlement is committed on the server.
  }
}

type Collected =
  | { kind: 'purchase'; purchase: Purchase }
  | { kind: 'cancelled' }
  | { kind: 'pending' };

/**
 * Wait for the purchase Google's sheet produces.
 *
 * `requestPurchase` resolves with a purchase on some versions and with nothing
 * on others, so the listeners are the source of truth: they are what the library
 * documents, and they fire for a purchase that was completed while the app was
 * elsewhere. The first completed event for this product wins and both
 * subscriptions are removed, so a second update cannot resolve a promise that is
 * already settled.
 *
 * A purchase Google reports as `pending` is not the answer: the update listener
 * fires again when the money is taken, and finishing a pending purchase would
 * acknowledge a payment Play has not received.
 */
function collectPurchase(iap: Billing, input: PlayPurchaseRequest): Promise<Collected> {
  return new Promise<Collected>((resolve, reject) => {
    let settled = false;
    let sawPending = false;

    const subscription = iap.purchaseUpdatedListener((purchase) => {
      if (purchase.productId !== input.productId) return;
      if (purchase.purchaseState === 'pending') {
        sawPending = true;
        return;
      }
      finish(() => resolve({ kind: 'purchase', purchase }));
    });
    const failures = iap.purchaseErrorListener((error) => {
      if (error.code === iap.ErrorCode.UserCancelled) {
        finish(() => resolve({ kind: 'cancelled' }));
        return;
      }
      finish(() => reject(new Error(error.message)));
    });

    const timeout = setTimeout(() => {
      finish(() => {
        if (sawPending) {
          resolve({ kind: 'pending' });
          return;
        }
        reject(
          new Error(
            'Google Play did not finish the purchase. If your payment sheet showed a charge, ' +
              'open this purchase again: it is resumed, not charged a second time.',
          ),
        );
      });
    }, PURCHASE_TIMEOUT_MS);

    function finish(complete: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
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
