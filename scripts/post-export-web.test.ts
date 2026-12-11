import { expect, test } from 'bun:test';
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

test('postExportWeb turns hydration off on 404.html, gates other pages on location.search, and fails when Expo drops a flag', async () => {
  await withTempDir(async (dir) => {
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
  })();

  await withTempDir(async (dir) => {
    await Bun.write(join(dir, '+not-found.html'), '<script></script>');
    await Bun.write(join(dir, 'index.html'), '<script></script>');

    await expect(postExportWeb(dir)).rejects.toThrow('__EXPO_ROUTER_HYDRATE__=true;');
  })();

  await withTempDir(async (dir) => {
    await Bun.write(
      join(dir, '+not-found.html'),
      '<script>globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>',
    );
    await Bun.write(join(dir, 'index.html'), '<script></script>');

    await expect(postExportWeb(dir)).rejects.toThrow('__EXPO_ROUTER_HYDRATE__=!location.search;');
  })();
});
