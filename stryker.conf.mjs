// @ts-check
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  appendPlugins: ['@hughescr/stryker-bun-runner'],
  testRunner: 'bun',
  // 'perTest' imports mutated files before each test file's mock.module() calls,
  // which breaks the react-native and @/ module mocks. Every mutant runs every test.
  coverageAnalysis: 'off',
  bun: {
    // entry-points.test.ts greps source text, which Stryker rewrites.
    bunArgs: ['--isolate', '--path-ignore-patterns=src/features/watchlist-media/entry-points.test.ts'],
  },
  mutate: [
    '{src,worker}/**/*.{ts,tsx}',
    '!**/*.test.{ts,tsx}',
    '!**/*.d.ts',
    '!src/lib/fonts/web-faces.ts',
  ],
  ignorePatterns: ['/.*/', 'android', 'ios', 'dist', 'docs', 'reports'],
  clearTextReporter: { logTests: false },
  reporters: ['clear-text', 'progress', 'html', 'json'],
  thresholds: { high: 80, low: 60, break: null },
};
