import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { postExportWeb } from './post-export-web';

function withTempDir(run: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shinobu-post-export-'));
    try {
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

describe('postExportWeb', () => {
  test(
    'writes 404.html with hydration off and gates every other HTML page on location.search',
    withTempDir(async (dir) => {
      await Bun.write(
        join(dir, '+not-found.html'),
        '<script>globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>',
      );
      await Bun.write(
        join(dir, 'index.html'),
        '<script>globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>',
      );
      await Bun.write(
        join(dir, 'search', 'index.html'),
        '<script>globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>',
      );

      await postExportWeb(dir);

      expect(await Bun.file(join(dir, '404.html')).text()).toContain(
        '__EXPO_ROUTER_HYDRATE__=false;',
      );
      expect(await Bun.file(join(dir, 'index.html')).text()).toContain(
        '__EXPO_ROUTER_HYDRATE__=!location.search;',
      );
      expect(await Bun.file(join(dir, 'search', 'index.html')).text()).toContain(
        '__EXPO_ROUTER_HYDRATE__=!location.search;',
      );
      expect(await Bun.file(join(dir, '+not-found.html')).text()).toContain(
        '__EXPO_ROUTER_HYDRATE__=!location.search;',
      );
    }),
  );

  test(
    'fails when Expo stops emitting the expected hydration flag',
    withTempDir(async (dir) => {
      await Bun.write(join(dir, '+not-found.html'), '<script></script>');
      await Bun.write(join(dir, 'index.html'), '<script></script>');

      await expect(postExportWeb(dir)).rejects.toThrow('__EXPO_ROUTER_HYDRATE__=true;');
    }),
  );

  test(
    'fails when index.html lacks the hydration flag',
    withTempDir(async (dir) => {
      await Bun.write(
        join(dir, '+not-found.html'),
        '<script>globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>',
      );
      await Bun.write(join(dir, 'index.html'), '<script></script>');

      await expect(postExportWeb(dir)).rejects.toThrow('__EXPO_ROUTER_HYDRATE__=!location.search;');
    }),
  );
});
