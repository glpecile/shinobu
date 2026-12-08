import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));


test('platform variants live in a directory, not a suffixed file', () => {
  const suffixed = [...new Bun.Glob('src/**/*.{web,ios,android,native}.{ts,tsx}').scanSync()]
    .filter((path) => !path.startsWith('src/app/') && !/\/index\.\w+\.tsx?$/.test(path));
  expect(suffixed).toEqual([]);
});

test('the Worker proxies are the four approved exceptions', () => {
  expect([...new Bun.Glob('**/*-proxy.ts').scanSync({ cwd: 'worker' })].toSorted()).toEqual([
    'api/fourchan-proxy.ts',
    'api/letterboxd-proxy.ts',
    'api/reddit-proxy.ts',
    'api/serializd-proxy.ts',
  ]);
});

test('Effect stays on a stable release', () => {
  expect(pkg.dependencies.effect).toMatch(/^\^?\d+\.\d+\.\d+$/);
});

test('no third-party dependency is patched without the owner approving it here', () => {
  expect('patchedDependencies' in pkg).toBe(false);
  expect(existsSync('patches')).toBe(false);
});

test('every cited doc exists', async () => {
  const cited = await Bun.$`git grep -ohE 'docs/[A-Za-z0-9_/-]+[.]md' -- ':!.agents' ':!.claude'`
    .nothrow()
    .text();
  const missing = [...new Set(cited.split('\n'))].filter((path) => path !== '' && !existsSync(path));
  expect(missing).toEqual([]);
});
