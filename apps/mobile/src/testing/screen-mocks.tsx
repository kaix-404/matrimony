/**
 * The stand-ins a rendered screen needs, registered by importing this module.
 *
 * `jest.mock` is hoisted within the file that calls it, so a shared helper cannot
 * export factories for each test to register — it has to register them itself.
 * The test imports this module before it imports the screen; this module's
 * `jest.mock` calls then run before the screen's import pulls the real paths in,
 * which is the same ordering a per-test block would have.
 *
 * Every screen test opens with `beforeEach(resetScreenMocks)`, so a rejection set
 * by one case cannot leak into the next.
 */

export const mockRouter = { back: jest.fn(), push: jest.fn(), replace: jest.fn() };

export const mockRequestOtp = jest.fn();
export const mockVerifyOtp = jest.fn();
export const mockRequestEmailOtp = jest.fn();
export const mockChangeEmail = jest.fn();
export const mockChangeMobile = jest.fn();
export const mockGetMyProfile = jest.fn();
export const mockGetMasterLists = jest.fn();
export const mockUpdateProfile = jest.fn();

export const mockSignIn = jest.fn();
export const mockReplaceSession = jest.fn();
export const mockRefreshUser = jest.fn();

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    router: mockRouter,
    // Screens load their data on focus; one mount is one focus in a test.
    useFocusEffect: (callback: () => void | (() => void)) => {
      React.useEffect(callback, [callback]);
    },
  };
});

// The frame reads its safe-area insets from the native provider, which no screen
// test renders; overriding the hook is all the screens need.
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

// One shape for every screen's session, so a test only stubs what it asserts on.
jest.mock('../lib/auth-context', () => ({
  useAuth: () => ({
    ready: true,
    token: 'access-token',
    signIn: mockSignIn,
    replaceSession: mockReplaceSession,
    refreshUser: mockRefreshUser,
  }),
}));

jest.mock('../lib/api-client', () => ({
  apiClient: {
    requestOtp: (...args: unknown[]) => mockRequestOtp(...args),
    verifyOtp: (...args: unknown[]) => mockVerifyOtp(...args),
    requestEmailOtp: (...args: unknown[]) => mockRequestEmailOtp(...args),
    changeEmail: (...args: unknown[]) => mockChangeEmail(...args),
    changeMobile: (...args: unknown[]) => mockChangeMobile(...args),
    getMyProfile: (...args: unknown[]) => mockGetMyProfile(...args),
    getMasterLists: (...args: unknown[]) => mockGetMasterLists(...args),
    updateProfile: (...args: unknown[]) => mockUpdateProfile(...args),
  },
}));

const ALL_MOCKS = [
  mockRouter.back,
  mockRouter.push,
  mockRouter.replace,
  mockRequestOtp,
  mockVerifyOtp,
  mockRequestEmailOtp,
  mockChangeEmail,
  mockChangeMobile,
  mockGetMyProfile,
  mockGetMasterLists,
  mockUpdateProfile,
  mockSignIn,
  mockReplaceSession,
  mockRefreshUser,
];

/** Clears what a previous case queued, leaving the mock wiring in place. */
export function resetScreenMocks(): void {
  for (const mock of ALL_MOCKS) {
    mock.mockReset();
  }
}
