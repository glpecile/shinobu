import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

/**
 * Trakt detachment derived state (plan 0034 U9, R12/R13).
 *
 * The Planning Contract's state diagram: a stored token *without* resolvable
 * credentials is `MigrationNeeded` — Trakt is gated out of every read/write
 * leg (one predicate, consumed by `useConnectedProviders`), the banner state
 * is on, and the session is never cleared. Env credentials no longer exist as
 * an activation path.
 */

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
// provider-config reaches anilist/config, which imports react-native for
// Platform.select (native vs web client id) — mirror just that surface.
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));

const { providerIsUsable, simklNeedsReconnect, traktNeedsCredentials, usableProviderIds } =
  await import('./trakt-migration');
const { setProviderClientId, setProviderSession } = await import('./tokens');
const { getClientIdForProvider } = await import('./provider-config');
const { traktClientId, traktClientSecret } = await import('@/lib/providers/trakt/config');

const ORIGINAL_ENV_ID = process.env.EXPO_PUBLIC_TRAKT_CLIENT_ID;
const ORIGINAL_ENV_SECRET = process.env.EXPO_PUBLIC_TRAKT_CLIENT_SECRET;

beforeEach(() => {
  store.clear();
  delete process.env.EXPO_PUBLIC_TRAKT_CLIENT_ID;
  delete process.env.EXPO_PUBLIC_TRAKT_CLIENT_SECRET;
});

afterAll(() => {
  process.env.EXPO_PUBLIC_TRAKT_CLIENT_ID = ORIGINAL_ENV_ID;
  process.env.EXPO_PUBLIC_TRAKT_CLIENT_SECRET = ORIGINAL_ENV_SECRET;
});

test('Trakt is usable only with a token and stored credentials, never env vars, and keeps its token when gated', () => {
  process.env.EXPO_PUBLIC_TRAKT_CLIENT_ID = 'env-cid';
  process.env.EXPO_PUBLIC_TRAKT_CLIENT_SECRET = 'env-secret';
  expect(traktClientId()).toBe('');
  expect(traktClientSecret()).toBe('');
  expect(getClientIdForProvider('trakt')).toBe('');
  const template = readFileSync(join(import.meta.dir, '../../../.env.template'), 'utf8');
  expect(template).not.toContain('EXPO_PUBLIC_TRAKT');

  setProviderSession('trakt', { accessToken: 'old-token' });
  setProviderSession('anilist', { accessToken: 'al-token' });
  setProviderSession('simkl', { accessToken: 'sk-token', refreshToken: 'sk-refresh' });
  expect(traktNeedsCredentials()).toBe(true);
  expect(providerIsUsable('trakt')).toBe(false);
  const gated = usableProviderIds();
  expect(gated).not.toContain('trakt');
  expect(gated).toContain('anilist');
  expect(gated).toContain('simkl');
  expect(store.get('session.trakt')).toBeDefined();

  setProviderClientId('trakt', 'byo-cid');
  expect(traktNeedsCredentials()).toBe(false);
  expect(providerIsUsable('trakt')).toBe(true);
  expect(usableProviderIds()).toContain('trakt');

  store.clear();
  setProviderClientId('trakt', 'byo-cid');
  expect(traktNeedsCredentials()).toBe(false);
  expect(usableProviderIds()).not.toContain('trakt');
});

test('a Simkl V1 or refused session, or an ended Hardcover one, is kept but needs a reconnect', () => {
  setProviderSession('simkl', { accessToken: 'v1-token' });
  expect(simklNeedsReconnect()).toBe(true);
  expect(usableProviderIds()).not.toContain('simkl');

  setProviderSession('simkl', { accessToken: 'at', refreshToken: 'rt', reconnectNeeded: true });
  expect(simklNeedsReconnect()).toBe(true);
  setProviderSession('simkl', { accessToken: 'at', refreshToken: 'rt' });
  expect(simklNeedsReconnect()).toBe(false);
  expect(usableProviderIds()).toContain('simkl');

  setProviderSession('hardcover', { accessToken: 'at', refreshToken: 'rt', reconnectNeeded: true });
  expect(providerIsUsable('hardcover')).toBe(false);
  expect(usableProviderIds()).not.toContain('hardcover');
  expect(store.get('session.hardcover')).toBeDefined();
});
