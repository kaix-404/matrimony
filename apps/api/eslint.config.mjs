import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

/**
 * Flat config for ESLint 9.
 *
 * The `lint` script previously referenced ESLint without it being installed,
 * so `npm run lint` failed for everyone. It is now a real dependency.
 *
 * The wall-clock guard near the end of this file is a regression fence around
 * `ClockService`: see the comment there.
 */
export default tseslint.config(
  {
    // Generated Prisma client output is not ours to lint.
    ignores: ['**/dist/**', '**/node_modules/**', '**/src/generated/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        // Tests are excluded from tsconfig.json (the build must not compile
        // them), so they need a project that includes them or every type-aware
        // rule fails to parse.
        project: ['./tsconfig.json', './tsconfig.eslint.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Unused arguments prefixed with `_` are the deliberate "required by the
      // interface, not used here" case, e.g. pipe signatures.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // An `any` defeats the point of the typed Prisma client, so it has to be
      // justified rather than slipped in.
      '@typescript-eslint/no-explicit-any': 'error',
      // Floating promises are a real bug class in Nest: an un-awaited async
      // service call fails silently.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    /*
     * Wall-clock guard.
     *
     * Every instant that decides a calendar boundary is supposed to come from
     * `ClockService`, which is what makes "one millisecond before expiry"
     * provable in a test. That property is invisible to review — a fresh
     * `new Date()` looks exactly like the injected one — so it decays the first
     * time somebody writes one, and the next boundary bug is only found in
     * production. This rule is the audit, kept honest: a new wall-clock read
     * fails the build instead of quietly leaving the clock behind.
     *
     * `new Date(instant)` is not banned, only the zero-argument form that reads
     * the system clock: parsing a stored timestamp is not a clock read. Likewise
     * `Date.parse` and arithmetic on a Date already in hand.
     *
     * The deliberate exceptions are commented `eslint-disable-next-line
     * no-restricted-syntax` directives next to the code, one per site, rather
     * than a file allowlist: a file-level exemption would also excuse the next
     * wall-clock read added to that file, which is the rot this exists to stop.
     */
    files: ['src/**/*.ts'],
    ignores: [
      // The one implementation allowed to read the system clock.
      'src/common/clock/**',
      // Tests and their doubles build instants as fixtures and compare against
      // them; their subject is the service under test, and a fixture that read
      // the clock would be the bug. `src/testing` holds exactly those doubles.
      'src/**/*.test.ts',
      'src/testing/**',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message:
            'Read the clock through ClockService (`this.clock.now()`), not `new Date()`. ' +
            'Only an instant that decides a boundary needs it; a record-only stamp, an ' +
            'elapsed-interval measurement, or a vendor-signed timestamp may keep the wall ' +
            'clock with an `// eslint-disable-next-line no-restricted-syntax -- <reason>` ' +
            'comment saying which it is.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message:
            'Read the clock through ClockService (`this.clock.nowMs()`), not `Date.now()`. ' +
            'Only an instant that decides a boundary needs it; a record-only stamp, an ' +
            'elapsed-interval measurement, or a vendor-signed timestamp may keep the wall ' +
            'clock with an `// eslint-disable-next-line no-restricted-syntax -- <reason>` ' +
            'comment saying which it is.',
        },
      ],
    },
  },
  {
    // Prisma tooling and config files run outside the app's module graph.
    files: ['prisma.config.ts', '**/*.config.ts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  // Must stay last: turns off anything that conflicts with Prettier.
  prettier,
);
