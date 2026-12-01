/**
 * Jest for the member app.
 *
 * `jest-expo` rather than plain babel-jest, which is what this workspace used
 * implicitly (there was no config at all). expo@57 ships `expo/virtual/env` as
 * real ESM, and babel-jest's default `transformIgnorePatterns` refuses to
 * transform anything under node_modules — so importing `expo-constants`
 * anywhere in a tested module died with `Unexpected token 'export'`. The preset
 * exists to know which node_modules packages Expo still has to transform, and
 * it also supplies the React Native mocks (Platform, NativeModules) the app's
 * logic modules touch.
 */
module.exports = {
  preset: 'jest-expo',
  // The suites live beside the code they cover, except the screen tests: those
  // sit in `src/__tests__/app` because expo-router treats every file under
  // `src/app` as a route, which bundled `@testing-library/react-native` — and
  // through it Node's `util` — into the Android release, failing the build.
  // The default `src` root discovery and the preset's transform cover both.
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
};
