import { fireEvent, render, screen } from '@testing-library/react-native';
import { SMS_UNAVAILABLE_CODE } from '@matrimony/shared';
import { ApiError } from '../../lib/api-errors';
import { mockRequestOtp, mockRouter, resetScreenMocks } from '../../testing/screen-mocks';
// Imported after the mocks above: the helper registers them, and this pulls the
// screen in behind it.
import AuthScreen from '../../app/auth';

// A cold first run has to transform the whole expo-router graph before the first
// press, which has taken over Jest's five-second default on this machine and
// failed the suite on the one run that matters — the first after a change. The
// work is bounded, just slower than the default allows.
jest.setTimeout(20_000);

/**
 * What the sign-in screen says when its code cannot be sent.
 *
 * `describeOtpSendFailure` is covered on its own, but that never proved this
 * screen reaches it: the copy is the last thing to break, and a screen that went
 * back to printing `e.message` would leave every describer test green while a
 * member read "try again later" for an hour-long wait or a wall of provider text.
 * These render the real screen and read what appears on it.
 */
describe('AuthScreen', () => {
  beforeEach(resetScreenMocks);

  async function requestCodeWith(error: ApiError): Promise<void> {
    mockRequestOtp.mockRejectedValueOnce(error);

    await render(<AuthScreen />);
    await fireEvent.changeText(screen.getByLabelText('Mobile number'), '9876543210');
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }));
  }

  it('names the wait a capped code reports instead of "try again later"', async () => {
    await requestCodeWith(
      new ApiError(
        429,
        'Too many verification codes requested for this number; please try again later.',
        null,
        3417,
      ),
    );

    // Fifty-seven minutes is what the budget sent; the bare message would have
    // read identically for the sixty-second cooldown.
    expect(await screen.findByText(/Try again in 57 minutes\.$/)).toBeTruthy();
    expect(mockRequestOtp).toHaveBeenCalledWith({ mobile: '9876543210', purpose: 'LOGIN' });
    // Nothing was sent, so the screen stays on the number step rather than
    // asking for a code that does not exist.
    expect(screen.getByLabelText('Mobile number')).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('explains an undeliverable code in words a member can act on', async () => {
    await requestCodeWith(
      new ApiError(
        503,
        'SMS verification is temporarily unavailable; please try again shortly.',
        SMS_UNAVAILABLE_CODE,
      ),
    );

    const copy = await screen.findByText(/could not text your code/i);
    // The provider's own problem — an empty wallet, a rejected template — is for
    // an operator reading logs, not for a stranger's phone.
    expect(JSON.stringify(copy.props.children)).not.toMatch(/MSG91|wallet|template/i);
  });
});
