import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { injectFixtures } from './fixture-export.ts';

const PAGE =
  '<!DOCTYPE html><html lang="en"><head><meta charSet="utf-8"/><script src="/app.js" defer></script></head><body></body></html>';

function runIn(hostname: string, script: string) {
  const stored = new Map<string, string>();
  const page = {
    location: { hostname, href: `http://${hostname}/` },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
    fetch: (): Promise<Response> => {
      throw new Error('reached the network');
    },
  };
  new Function('globalThis', 'window', script)(page, page);
  return { stored, fetch: page.fetch as unknown as typeof fetch };
}

test('every exported page loads the fixtures first, and they reach no network', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shinobu-fixtures-'));
  try {
    const pages = ['index.html', 'details/[provider]/[id].html'];
    for (const page of pages) await Bun.write(join(dir, page), PAGE);
    await injectFixtures(dir);

    for (const page of pages) {
      const html = readFileSync(join(dir, page), 'utf8');
      const fixtures = html.indexOf('<script src="/__fixtures.js"></script>');
      expect(fixtures).toBeGreaterThan(html.indexOf('<head>'));
      expect(fixtures).toBeLessThan(html.indexOf('/app.js'));
    }

    const script = readFileSync(join(dir, '__fixtures.js'), 'utf8');
    const signedIn = runIn('localhost', script);
    expect([...signedIn.stored.keys()].toSorted()).toEqual([
      'session\\session.anilist',
      'session\\session.hardcover',
      'session\\session.letterboxd',
      'session\\session.serializd',
      'session\\session.simkl',
    ]);
    const signedOut = runIn('127.0.0.1', script);
    expect(signedOut.stored.size).toBe(0);
    for (const { fetch } of [signedIn, signedOut]) {
      expect((await fetch('https://example.com/unknown')).status).toBe(404);
      expect((await fetch('https://api.simkl.com/sync/history', { method: 'POST' })).status).toBe(
        405,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
