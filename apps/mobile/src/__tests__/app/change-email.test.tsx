import { fireEvent, render, screen } from '@testing-library/react-native';
import { ApiError } from '../../lib/api-errors';
import { mockRequestEmailOtp, resetScreenMocks } from '../../testing/screen-mocks';
// Imported after the mocks above: the helper registers them, and this pulls the
// screen in behind it.
import ChangeEmailScreen from '../../app/change-email';

// Cold first run: see auth.test.tsx. Rendering this screen pulls the same
// expo-router graph, which has exceeded Jest's five-second default while cold.
jest.setTimeout(20_000);

/**
 * What the email code screen says when the send is refused.
 *
 * `/auth/email/otp` is capped by the same per-number and per-source budget as the
 * SMS route, so its 429 carries `retry_after_seconds`. The describer is tested on
 * its own in `api-errors.test.ts`, but that never proved the screen calls it: the
 * screen used to print `e.message` and would have kept doing so with every
 * describer test still green. This renders the real screen and reads what a member
 * would see.
 */
describe('ChangeEmailScreen', () => {
  beforeEach(resetScreenMocks);

  it('names the wait a spent budget reports instead of "try again later"', async () => {
    mockRequestEmailOtp.mockRejectedValueOnce(
      new ApiError(
        429,
        'Too many verification codes requested for this number; please try again later.',
        null,
        3417,
      ),
    );

    await render(<ChangeEmailScreen />);
    await fireEvent.changeText(screen.getByLabelText('Email address'), 'new@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }));

    // Fifty-seven minutes and change is the number the API sent; the bare message
    // would have read identically for a sixty-second cooldown.
    expect(await screen.findByText(/Try again in 57 minutes\.$/)).toBeTruthy();
    expect(mockRequestEmailOtp).toHaveBeenCalledWith('new@example.com', 'access-token');
  });
});
