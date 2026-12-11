import { describe, expect, mock, test } from 'bun:test';

import type { WatchlistEntry } from '@/features/watchlist/types';
import type { ProviderId } from '@/lib/providers/types';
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
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdFetch: async () => new Response('{}'),
  serializdBaseUrl: 'https://api.test',
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { hasWatchlistReadLeg, shouldOfferWatchlistAdd, splitWatchlistRemoveTargets } =
  await import('./remove-targets');

const CONNECTED: ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd'];

function film(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'trakt-1',
    title: 'A Film',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-27T00:00:00.000Z',
    year: 1997,
    externalIds: { trakt: 1, tmdb: 77, letterboxd: 'a-film' },
    ...overrides,
  };
}

function series(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return film({
    id: 'trakt-9',
    title: 'A Show',
    type: 'TV',
    externalIds: { trakt: 9, tmdb: 99 },
    ...overrides,
  });
}

function entryFor(item: NormalizedMediaItem, sources: ProviderId[]): WatchlistEntry {
  return { id: item.id, item, sources, sourceIds: [item.id] };
}

describe('a grouped book’s removal', () => {
  const book = film({
    id: 'hardcover-61',
    type: 'BOOK',
    externalIds: { hardcover: 61, anilist: 999 },
    bridgedAniList: { id: 143703, title: 'Nisemonogatari' },
  });

  test('removes the AniList entry the card holds, and never reaches AniList for a Hardcover-only book', () => {
    const connected: ProviderId[] = ['anilist', 'hardcover'];
    const split = splitWatchlistRemoveTargets(book, ['anilist', 'hardcover'], connected, 'ios', []);
    expect(split.item.externalIds).toEqual({ hardcover: 61, anilist: 143703 });
    expect(splitWatchlistRemoveTargets(book, ['hardcover'], connected, 'ios', [])).toMatchObject({
      targets: ['hardcover'],
      unknown: [],
    });
    expect(
      splitWatchlistRemoveTargets(book, ['hardcover'], connected, 'ios', [
        { provider: 'anilist', message: 'down' },
      ]),
    ).toMatchObject({ targets: ['hardcover'], unknown: ['anilist'] });
  });
});

describe('hasWatchlistReadLeg — who can prove absence (R35)', () => {
  test('only a connected leg that read the whole list without error proves absence', () => {
    expect(hasWatchlistReadLeg('trakt', CONNECTED, [])).toBe(true);
    expect(hasWatchlistReadLeg('trakt', CONNECTED, [{ provider: 'trakt', message: '502' }])).toBe(
      false,
    );
    expect(hasWatchlistReadLeg('letterboxd', ['trakt'], [])).toBe(false);
    expect(hasWatchlistReadLeg('letterboxd', CONNECTED, [], [])).toBe(true);
    expect(hasWatchlistReadLeg('letterboxd', CONNECTED, [], ['letterboxd'])).toBe(false);
  });
});

describe('splitWatchlistRemoveTargets — writes follow `sources` (R35)', () => {
  test('writes only to sources, marks unread legs unknown, and skips proven-absent ones silently', () => {
    const show = splitWatchlistRemoveTargets(series(), ['trakt'], CONNECTED, 'ios', []);
    expect(show.targets).toEqual(['trakt']);
    expect(show.manual).toEqual([]);
    expect(show.unknown).toEqual(['serializd']);

    const absent = splitWatchlistRemoveTargets(film(), ['trakt'], CONNECTED, 'ios', []);
    expect(absent.targets).toEqual(['trakt']);
    expect(absent.manual).toEqual([]);
    expect(absent.unknown).toEqual([]);

    const failed = splitWatchlistRemoveTargets(film(), ['letterboxd'], CONNECTED, 'ios', [
      { provider: 'trakt', message: '502' },
    ]);
    expect(failed.targets).toEqual(['letterboxd']);
    expect(failed.manual).toEqual([]);
    expect(failed.unknown).toEqual(['trakt']);
  });

  test('Letterboxd removes on native and with a supporting web userscript, otherwise stays manual', () => {
    for (const platform of ['ios', 'android']) {
      const split = splitWatchlistRemoveTargets(
        film(),
        ['trakt', 'letterboxd'],
        CONNECTED,
        platform,
        [],
      );
      expect(split.targets).toEqual(['trakt', 'letterboxd']);
      expect(split.manual).toEqual([]);
    }
    const web = splitWatchlistRemoveTargets(film(), ['trakt', 'letterboxd'], CONNECTED, 'web', []);
    expect(web.targets).toEqual(['trakt']);
    expect(web.manual).toEqual(['letterboxd']);
    const scripted = splitWatchlistRemoveTargets(
      film(),
      ['trakt', 'letterboxd'],
      CONNECTED,
      'web',
      [],
      [],
      true,
    );
    expect(scripted.targets).toEqual(['trakt', 'letterboxd']);
    expect(scripted.manual).toEqual([]);
  });
});

describe('shouldOfferWatchlistAdd — R12 as amended for /watchlist', () => {
  test('offers an add row only when a provider with a healthy, complete leg lacks the item', () => {
    const both = ['trakt', 'letterboxd'] as ProviderId[];
    expect(shouldOfferWatchlistAdd(entryFor(film(), both), both, 'ios')).toBe(false);
    expect(shouldOfferWatchlistAdd(entryFor(film(), ['letterboxd']), both, 'ios')).toBe(true);
    expect(shouldOfferWatchlistAdd(entryFor(series(), ['trakt']), CONNECTED, 'ios')).toBe(false);

    const traktOnly = entryFor(film(), ['trakt']);
    expect(shouldOfferWatchlistAdd(traktOnly, both, 'ios')).toBe(true);
    expect(
      shouldOfferWatchlistAdd(traktOnly, both, 'ios', [{ provider: 'letterboxd', message: '502' }]),
    ).toBe(false);
    expect(shouldOfferWatchlistAdd(traktOnly, both, 'ios', [], ['letterboxd'])).toBe(false);
  });
});
