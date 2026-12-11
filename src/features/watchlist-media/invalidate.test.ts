import type { QueryClient } from '@tanstack/react-query';
import { describe, expect, mock, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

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
mock.module('react-native', () => ({
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => new Response('{}'),
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));
const { invalidateAfterWatchlist, shouldRefreshNotifications } = await import('./invalidate');
// Real sessions against faked MMKV: bun's mock.module is process-global and would break other test files importing these modules.
const { connectLetterboxd } = await import('@/state/session/letterboxd');
connectLetterboxd('gian');

const SHOW: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-27T00:00:00.000Z',
  externalIds: { trakt: 1, anilist: 9, tmdb: 77 },
};

function recordingClient(): { client: QueryClient; keys: string[] } {
  const keys: string[] = [];
  const client = {
    invalidateQueries: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      keys.push(queryKey.join('/'));
    },
  } as unknown as QueryClient;
  return { client, keys };
}

function localDate(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

describe('invalidateAfterWatchlist (plan 0031 KTD-5/R19)', () => {
  test('each provider invalidates the prefixes of the reads its write changed, and none means nothing', () => {
    const trakt = recordingClient();
    invalidateAfterWatchlist(trakt.client, SHOW, ['trakt']);
    expect(trakt.keys).toContain('trakt/my-calendar');
    expect(trakt.keys.some((key) => key.startsWith('trakt/my-calendar/'))).toBe(false);
    expect(trakt.keys).toContain('trakt/watchlist');
    expect(trakt.keys.some((key) => key.startsWith('trakt/watchlist/'))).toBe(false);

    const anilist = recordingClient();
    invalidateAfterWatchlist(anilist.client, SHOW, ['anilist']);
    expect(anilist.keys).toContain('anilist/current-anime-entries');
    expect(anilist.keys.some((key) => key.startsWith('anilist/entry-state/9/'))).toBe(true);
    expect(anilist.keys).toContain('anilist/relations/9');

    const manga = recordingClient();
    invalidateAfterWatchlist(manga.client, { ...SHOW, type: 'MANGA' }, ['anilist']);
    expect(manga.keys).toContain('anilist/current-manga-entries');
    expect(manga.keys).not.toContain('anilist/current-anime-entries');

    const letterboxd = recordingClient();
    invalidateAfterWatchlist(letterboxd.client, SHOW, ['letterboxd']);
    expect(letterboxd.keys).toContain('letterboxd/watchlist/gian');
    expect(letterboxd.keys).toContain('letterboxd/watchlist-pages/gian');

    const simkl = recordingClient();
    invalidateAfterWatchlist(simkl.client, SHOW, ['simkl']);
    expect(simkl.keys).toContain('simkl/all-items');
    expect(simkl.keys).toContain('simkl/activities');

    const none = recordingClient();
    invalidateAfterWatchlist(none.client, SHOW, []);
    expect(none.keys).toEqual([]);
  });

  test('the gatherers are invalidated after the provider keys, not before', () => {
    const { client, keys } = recordingClient();
    invalidateAfterWatchlist(client, SHOW, ['trakt', 'anilist']);
    expect(keys.indexOf('watchlist/inputs')).toBe(keys.length - 1);
    expect(keys.indexOf('up-next/inputs')).toBe(keys.length - 2);
    expect(keys.indexOf('trakt/my-calendar')).toBeLessThan(keys.indexOf('up-next/inputs'));
  });
});

describe('shouldRefreshNotifications (plan 0031 R19/R20)', () => {
  test('regathers only on native for a release inside the next seven days', () => {
    const film: NormalizedMediaItem = { ...SHOW, type: 'MOVIE' };
    expect(
      shouldRefreshNotifications(
        {
          ...film,
          title: 'Perfect Blue',
          year: 1997,
          releaseDate: '1997-08-05',
          releaseCalendar: { theatrical: '1997-08-05', physical: '1998-09-01' },
        },
        'ios',
      ),
    ).toBe(false);
    expect(
      shouldRefreshNotifications(
        {
          ...film,
          title: 'Out theatrically, streaming Tuesday',
          releaseDate: '2026-05-01',
          releaseCalendar: { theatrical: '2026-05-01', digital: localDate(3) },
        },
        'ios',
      ),
    ).toBe(true);
    expect(
      shouldRefreshNotifications({ ...film, releaseCalendar: { digital: localDate(9) } }, 'ios'),
    ).toBe(false);
    expect(
      shouldRefreshNotifications({ ...film, releaseCalendar: { digital: localDate(3) } }, 'web'),
    ).toBe(false);
    expect(shouldRefreshNotifications(SHOW, 'ios')).toBe(false);
  });
});
