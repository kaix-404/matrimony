import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { PaymentStatusResponse } from '@matrimony/shared';
import { AppShell } from '../components/AppShell';
import { PrimaryButton } from '../components/PrimaryButton';
import { ScreenHeader } from '../components/ScreenHeader';
import { apiClient } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { purchaseWithPlay } from '../lib/play-billing';
import { colors, spacing, typography } from '../theme/tokens';

/**
 * How long to wait for the gateway's webhook before telling the user the
 * payment is still settling. The unlock is written by the webhook, never by the
 * client, so after checkout returns there is a real gap that polling bridges.
 */
const POLL_INTERVAL_MS = 2_000;
const MAX_POLLS = 12;

type Phase = 'checkout' | 'verifying' | 'confirmed' | 'pending' | 'failed';

/**
 * The web build renders in a browser, where `react-native-webview` has no
 * implementation: a WebView here would show a blank panel.
 *
 * `document` is the test, not `Platform.OS`, because this file is bundled for
 * both and the browser is the only platform that has one.
 */
const isBrowser = typeof document !== 'undefined';

const RAZORPAY_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayOutcome {
  error?: { description?: string };
}

interface RazorpayInstance {
  open(): void;
  on(event: string, handler: (response: RazorpayOutcome) => void): void;
}

/** The global the gateway's script installs. */
interface RazorpayWindow {
  Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
}

let razorpayScript: Promise<boolean> | null = null;

/**
 * Loads Razorpay's checkout script into the page, once.
 *
 * The native path ships the same script inside the WebView's HTML; a browser has
 * to inject it instead, and memoising the promise keeps a re-render from adding
 * a second copy of it — which would redefine `window.Razorpay` mid-checkout.
 */
function loadRazorpayScript(): Promise<boolean> {
  if (!isBrowser) return Promise.resolve(false);
  if (razorpayScript) return razorpayScript;

  razorpayScript = new Promise<boolean>((resolve) => {
    if ((window as unknown as RazorpayWindow).Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = RAZORPAY_SRC;
    script.async = true;
    script.addEventListener('load', () => resolve(true));
    script.addEventListener('error', () => resolve(false));
    document.head.appendChild(script);
  });

  return razorpayScript;
}

/** Why this order exists; decides the copy and where a success returns to. */
type Purpose = 'UNLOCK' | 'SETUP_FEE';

/**
 * Checkout, for whichever provider the order named.
 *
 * The order is created by the API (`POST /payments/unlocks` or
 * `POST /payments/setup-fee`), and its response decides what happens here:
 *
 *   * a `product_id` is a Play order — Google's own sheet is opened, and the
 *     purchase token it produces is sent to the API to be verified;
 *   * a `key_id` is a Razorpay order — its checkout is hosted in a WebView.
 *
 * Neither path decides that a payment succeeded. The Razorpay half polls the
 * server until the signed webhook has settled it, and the Play half waits for
 * the server's verdict on the token before the purchase is acknowledged; the
 * server is the sole authority either way (section 40).
 */
export default function CheckoutScreen() {
  const params = useLocalSearchParams<{
    payment_id?: string;
    order_id?: string;
    key_id?: string;
    product_id?: string;
    amount_minor?: string;
    name?: string;
    profile_id?: string;
    purpose?: string;
  }>();
  const { token, refreshUser } = useAuth();
  const insets = useSafeAreaInsets();

  const paymentId = params.payment_id;
  const orderId = params.order_id;
  const keyId = params.key_id;
  const amountMinor = params.amount_minor ? Number(params.amount_minor) : NaN;
  const profileId = params.profile_id;
  const purpose: Purpose = params.purpose === 'SETUP_FEE' ? 'SETUP_FEE' : 'UNLOCK';
  const productId = params.product_id;

  /** Which half of the contract this order carried. */
  const viaPlay = typeof productId === 'string' && productId !== '';

  const [phase, setPhase] = useState<Phase>('checkout');
  const [message, setMessage] = useState<string | null>(null);

  // A Play order needs the payment and the product; a Razorpay one needs the
  // order, the publishable key and the amount. Asking for both halves would
  // reject every order this build can actually take.
  const missing =
    !paymentId || (viaPlay ? false : !orderId || !keyId || !Number.isFinite(amountMinor));

  const description =
    purpose === 'SETUP_FEE'
      ? 'One-time account setup fee'
      : `Unlock contact with ${params.name ?? ''}`.trim();

  const html = useMemo(() => {
    // Only Razorpay has a page to host; a Play purchase is Google's own sheet.
    if (missing || viaPlay) return '';
    return checkoutHtml({
      keyId: keyId as string,
      orderId: orderId as string,
      amountMinor,
      description,
    });
  }, [missing, viaPlay, keyId, orderId, amountMinor, description]);

  /**
   * Where a finished payment returns to. A setup fee is not tied to a member,
   * so it lands back on the feed — after `refreshUser`, so the account is no
   * longer held behind the fee gate.
   */
  const goAfterDone = useCallback(() => {
    if (purpose === 'SETUP_FEE') {
      void refreshUser();
      router.replace('/');
      return;
    }
    if (!profileId) {
      router.back();
      return;
    }
    // The member screen reloads on focus, so returning here shows the now
    // unlocked contact without a manual refresh.
    router.replace({ pathname: '/member/[id]', params: { id: profileId } });
  }, [profileId, purpose, refreshUser]);

  /** Poll the server until it confirms the unlock, fails, or time runs out. */
  const verify = useCallback(async () => {
    if (!token || !paymentId) return;
    setPhase('verifying');
    setMessage(null);
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      let status: PaymentStatusResponse;
      try {
        status = await apiClient.getPaymentStatus(paymentId, token);
      } catch (e) {
        setPhase('failed');
        setMessage(e instanceof Error ? e.message : 'Could not confirm the payment.');
        return;
      }
      if (status.status === 'SUCCESS') {
        // The webhook is what activates the account, so re-reading the caller
        // here is what clears the setup-fee gate.
        if (purpose === 'SETUP_FEE') await refreshUser();
        setPhase('confirmed');
        return;
      }
      if (status.status === 'FAILED' || status.status === 'CANCELLED') {
        setPhase('failed');
        setMessage('The payment did not go through.');
        return;
      }
      await delay(POLL_INTERVAL_MS);
    }
    // Paid at the gateway but the confirmation has not landed yet; the unlock
    // will appear once the webhook is processed, so this is not an error.
    setPhase('pending');
    setMessage('Payment received. Confirmation is taking longer than usual.');
  }, [token, paymentId, purpose, refreshUser]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let payload: { type?: string; message?: string };
      try {
        payload = JSON.parse(event.nativeEvent.data) as typeof payload;
      } catch {
        return;
      }
      if (payload.type === 'success') {
        void verify();
      } else if (payload.type === 'failed') {
        setPhase('failed');
        setMessage(payload.message ?? 'The payment failed.');
      } else if (payload.type === 'dismissed') {
        setPhase('failed');
        setMessage('Checkout was closed before payment.');
      }
    },
    [verify],
  );

  useEffect(() => {
    if (missing) {
      setPhase('failed');
      setMessage('This payment session is incomplete. Please start again.');
    }
  }, [missing]);

  /**
   * Play: buy through Google's sheet, then hand the token to the server.
   *
   * Nothing is granted here. The purchase is acknowledged on the device only
   * after `/payments/play/verify` has read the token back from Google and settled
   * the payment, so a refused purchase stays refundable.
   */
  const startedPlay = useRef(false);

  const verifyPlay = useCallback(
    async (purchase: { productId: string; purchaseToken: string }) => {
      if (!token || !paymentId) throw new Error('This payment session is incomplete.');
      const status = await apiClient.verifyPlayPurchase(
        paymentId,
        purchase.productId,
        purchase.purchaseToken,
        token,
      );
      if (status.status !== 'SUCCESS') {
        // Pending at Google: the purchase exists but is not money yet, and the
        // token will verify once it settles.
        throw new Error('Google Play has not completed this purchase yet.');
      }
      // The setup-fee gate is decided by the account, so re-read it before the
      // screen says the account is active.
      if (purpose === 'SETUP_FEE') await refreshUser();
    },
    [token, paymentId, purpose, refreshUser],
  );

  const startPlay = useCallback(async () => {
    if (!viaPlay || missing) return;
    setPhase('verifying');
    setMessage(null);

    try {
      const outcome = await purchaseWithPlay({
        productId: productId as string,
        verify: verifyPlay,
      });
      if (outcome.status === 'cancelled') {
        setPhase('failed');
        setMessage('Checkout was closed before payment.');
        return;
      }
      if (outcome.status === 'unavailable') {
        setPhase('failed');
        setMessage(outcome.reason);
        return;
      }
      if (outcome.status === 'pending') {
        // Google has the purchase but has not taken the money: the token
        // verifies once it does, and reopening this purchase resumes it.
        setPhase('pending');
        setMessage(
          'Google Play is still processing this payment. It completes when your bank confirms it.',
        );
        return;
      }
      setPhase('confirmed');
    } catch (error) {
      setPhase('failed');
      setMessage(error instanceof Error ? error.message : 'The payment did not go through.');
    }
  }, [viaPlay, missing, productId, verifyPlay]);

  useEffect(() => {
    if (!viaPlay || missing || startedPlay.current) return;
    startedPlay.current = true;
    void startPlay();
  }, [viaPlay, missing, startPlay]);

  /** Opens the gateway in the page itself, the way a browser expects. */
  const openedInBrowser = useRef(false);

  useEffect(() => {
    if (!isBrowser || viaPlay || missing || openedInBrowser.current) return;
    openedInBrowser.current = true;

    let cancelled = false;
    void (async () => {
      const ready = await loadRazorpayScript();
      if (cancelled) return;

      const Gateway = (window as unknown as RazorpayWindow).Razorpay;
      if (!ready || !Gateway) {
        setPhase('failed');
        setMessage('Could not open the payment page.');
        return;
      }

      try {
        const checkout = new Gateway({
          key: keyId,
          order_id: orderId,
          amount: String(amountMinor),
          currency: 'INR',
          name: 'Networth Matrimony',
          description,
          theme: { color: colors.primary },
          // Same contract as the WebView path: the client never decides that a
          // payment succeeded, it only asks the server to reconcile.
          handler: () => {
            void verify();
          },
          modal: {
            ondismiss: () => {
              setPhase('failed');
              setMessage('Checkout was closed before payment.');
            },
          },
        });
        checkout.on('payment.failed', (response) => {
          setPhase('failed');
          setMessage(response.error?.description ?? 'The payment failed.');
        });
        checkout.open();
      } catch (error) {
        setPhase('failed');
        setMessage(error instanceof Error ? error.message : 'Could not open the payment page.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [missing, viaPlay, keyId, orderId, amountMinor, description, verify]);

  return (
    <AppShell>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <ScreenHeader
          title={purpose === 'SETUP_FEE' ? 'Account setup fee' : 'Unlock contact'}
          onBack={() => router.back()}
        />
        {phase === 'checkout' && !missing ? (
          viaPlay ? (
            <View style={styles.body}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.text}>Opening Google Play…</Text>
            </View>
          ) : isBrowser ? (
            <View style={styles.body}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.text}>Opening secure checkout…</Text>
            </View>
          ) : (
            <WebView
              originWhitelist={['*']}
              source={{ html }}
              onMessage={onMessage}
              style={styles.web}
              onError={() => {
                setPhase('failed');
                setMessage('Could not open the payment page.');
              }}
            />
          )
        ) : (
          <View style={styles.body}>
            {phase === 'verifying' ? (
              <>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.text}>Confirming your payment…</Text>
              </>
            ) : null}
            {phase === 'confirmed' ? (
              <>
                <Text style={styles.heading}>
                  {purpose === 'SETUP_FEE' ? 'Payment received' : 'Contact unlocked'}
                </Text>
                <Text style={styles.text}>
                  {purpose === 'SETUP_FEE'
                    ? 'Your account is now active. You can start browsing profiles.'
                    : "This member's details are now visible to you."}
                </Text>
              </>
            ) : null}
            {phase === 'pending' ? (
              <>
                <Text style={styles.heading}>Almost there</Text>
                <Text style={styles.text}>{message}</Text>
              </>
            ) : null}
            {phase === 'failed' ? (
              <>
                <Text style={styles.heading}>Payment not completed</Text>
                <Text style={styles.text}>{message ?? 'Please try again.'}</Text>
              </>
            ) : null}
          </View>
        )}
        {phase !== 'checkout' ? (
          <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}>
            {phase === 'confirmed' ? (
              <PrimaryButton
                label={purpose === 'SETUP_FEE' ? 'Go to home' : 'View contact'}
                onPress={goAfterDone}
              />
            ) : null}
            {phase === 'pending' ? (
              <PrimaryButton
                label="Check again"
                // A Play purchase is resumed through Google rather than polled:
                // the token verifies only once Play says the money is taken.
                onPress={() => void (viaPlay ? startPlay() : verify())}
              />
            ) : null}
            {phase === 'failed' ? (
              <PrimaryButton
                label={purpose === 'SETUP_FEE' ? 'Back' : 'Back to profile'}
                onPress={goAfterDone}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </AppShell>
  );
}

/**
 * The checkout page.
 *
 * Values are injected with `JSON.stringify` so a merchant name or description
 * containing a quote cannot break out of the string literal. Amounts are paise,
 * matching the order; the gateway ignores a mismatch in favour of the order it
 * was created with, but sending the same number keeps the display honest.
 */
function checkoutHtml(input: {
  keyId: string;
  orderId: string;
  amountMinor: number;
  description: string;
}): string {
  return `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
    <style>
      html, body { margin: 0; height: 100%; background: ${colors.background}; }
    </style>
  </head>
  <body>
    <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
    <script>
      function post(payload) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      }
      try {
        var options = {
          key: ${JSON.stringify(input.keyId)},
          order_id: ${JSON.stringify(input.orderId)},
          amount: ${JSON.stringify(String(input.amountMinor))},
          currency: 'INR',
          name: 'Networth Matrimony',
          description: ${JSON.stringify(input.description)},
          theme: { color: ${JSON.stringify(colors.primary)} },
          handler: function (response) {
            post({ type: 'success', payment_id: response.razorpay_payment_id });
          },
          modal: {
            ondismiss: function () { post({ type: 'dismissed' }); }
          }
        };
        var rzp = new Razorpay(options);
        rzp.on('payment.failed', function (response) {
          var description = response && response.error && response.error.description;
          post({ type: 'failed', message: description || 'The payment failed.' });
        });
        rzp.open();
      } catch (error) {
        post({ type: 'failed', message: String((error && error.message) || error) });
      }
    </script>
  </body>
</html>`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  web: {
    flex: 1,
    backgroundColor: colors.background,
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.screenX,
  },
  heading: {
    color: colors.textPrimary,
    ...typography.h1,
    textAlign: 'center',
  },
  text: {
    color: colors.textMuted,
    ...typography.body,
    textAlign: 'center',
  },
  footer: {
    paddingHorizontal: spacing.screenX,
    paddingTop: spacing.md,
  },
});
