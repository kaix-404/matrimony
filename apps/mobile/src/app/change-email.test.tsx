import { fireEvent, render, screen } from '@testing-library/react-native';
import ChangeEmailScreen from './change-email';
import { ApiError } from '../lib/api-errors';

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

const mockRequestEmailOtp = jest.fn();

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
}));

// The safe-area hook is the only native module the frame needs; the provider is
// not rendered by the screen, so overriding the hook is enough.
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
  useAuth: () => ({ token: 'access-token', refreshUser: jest.fn() }),
}));

jest.mock('../lib/api-client', () => ({
  apiClient: {
    requestEmailOtp: (...args: unknown[]) => mockRequestEmailOtp(...args),
    changeEmail: jest.fn(),
  },
}));

describe('ChangeEmailScreen', () => {
  beforeEach(() => {
    mockRequestEmailOtp.mockReset();
  });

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
