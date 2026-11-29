import { fireEvent, render, screen } from '@testing-library/react-native';
import ChangeMobileScreen from './change-mobile';
import { ApiError } from '../lib/api-errors';

/**
 * What the number-change screen says when the code cannot be sent.
 *
 * Its code comes from the same `/auth/otp/request` the sign-in screen uses, so a
 * spent budget answers 429 with `retry_after_seconds`. The screen used to print
 * `e.message`, which dropped the wait and left "try again later" for an hour-long
 * ceiling and a one-minute cooldown alike. This renders the real screen so the
 * copy is pinned where a member reads it, not only in the describer.
 */

const mockRequestOtp = jest.fn();

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
}));

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

jest.mock('../lib/use-require-auth', () => ({
  useRequireAuth: () => ({ ready: true }),
}));

jest.mock('../lib/auth-context', () => ({
  useAuth: () => ({ token: 'access-token', replaceSession: jest.fn() }),
}));

jest.mock('../lib/api-client', () => ({
  apiClient: {
    requestOtp: (...args: unknown[]) => mockRequestOtp(...args),
    changeMobile: jest.fn(),
  },
}));

describe('ChangeMobileScreen', () => {
  beforeEach(() => {
    mockRequestOtp.mockReset();
  });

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
