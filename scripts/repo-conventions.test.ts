import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));


test('platform variants live in a directory, not a suffixed file', () => {
  // Expo Router routes can't be directories, so src/app keeps its suffixed layouts.
  const suffixed = [...new Bun.Glob('src/**/*.{web,ios,android,native}.{ts,tsx}').scanSync()]
    .filter((path) => !path.startsWith('src/app/') && !/\/index\.\w+\.tsx?$/.test(path))
    .filter((path) => !/\.test\.tsx?$/.test(path));
  expect(suffixed).toEqual([]);
});

test('the Worker proxies are the four approved exceptions', () => {
  // A provider without CORS is native-only on web; a new proxy needs the owner's approval first.
  expect(readdirSync('worker')
      .filter((file) => file.endsWith('-proxy.ts'))
      .toSorted()).toEqual([
    'fourchan-proxy.ts',
    'letterboxd-proxy.ts',
    'reddit-proxy.ts',
    'serializd-proxy.ts',
  ]);
});

test('Effect stays on a stable release', () => {
  expect(pkg.dependencies.effect).toMatch(/^\^?\d+\.\d+\.\d+$/);
});

test('no third-party dependency is patched without the owner approving it here', () => {
  expect('patchedDependencies' in pkg).toBe(false);
  expect(existsSync('patches')).toBe(false);
});
