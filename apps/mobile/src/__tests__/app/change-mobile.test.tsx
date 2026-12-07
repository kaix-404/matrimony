import { fireEvent, render, screen } from '@testing-library/react-native';
import { ApiError } from '../../lib/api-errors';
import { mockRequestOtp, resetScreenMocks } from '../../testing/screen-mocks';
// Imported after the mocks above: the helper registers them, and this pulls the
// screen in behind it.
import ChangeMobileScreen from '../../app/change-mobile';

// Cold first run: see auth.test.tsx. Rendering this screen pulls the same
// expo-router graph, which has exceeded Jest's five-second default while cold.
jest.setTimeout(20_000);

/**
 * What the number-change screen says when the code cannot be sent.
 *
 * Its code comes from the same `/auth/otp/request` the sign-in screen uses, so a
 * spent budget answers 429 with `retry_after_seconds`. The screen used to print
 * `e.message`, which dropped the wait and left "try again later" for an hour-long
 * ceiling and a one-minute cooldown alike. This renders the real screen so the
 * copy is pinned where a member reads it, not only in the describer.
 */
describe('ChangeMobileScreen', () => {
  beforeEach(resetScreenMocks);

  it('names the wait a capped request reports instead of "try again later"', async () => {
    mockRequestOtp.mockRejectedValueOnce(
      new ApiError(
        429,
        'Too many verification codes requested for this number; please try again later.',
        null,
        900,
      ),
    );

    await render(<ChangeMobileScreen />);
    await fireEvent.changeText(screen.getByLabelText('New mobile number'), '9876500001');
    await fireEvent.press(screen.getByRole('button', { name: 'Send code' }));

    expect(await screen.findByText(/Try again in 15 minutes\.$/)).toBeTruthy();
    expect(mockRequestOtp).toHaveBeenCalledWith({
      mobile: '9876500001',
      purpose: 'CHANGE_MOBILE',
    });
  });
});
