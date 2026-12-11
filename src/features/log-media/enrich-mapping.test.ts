import { QueryClient } from '@tanstack/react-query';
import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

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
const platform = { OS: 'web', select: (spec: Record<string, unknown>) => spec.web };
mock.module('react-native', () => ({ Platform: platform }));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));
mock.module('@/state/queries/letterboxd', () => ({
  cachedLetterboxdFilm: () => {
    throw new Error('Unexpected Letterboxd read');
  },
}));
mock.module('@/state/queries/reading-bridge', () => ({
  cachedReadingBridge: () => {
    throw new Error('Unexpected reading bridge');
  },
}));

const ids = { simkl: 3173582, anilist: 213805, tvdb: 459627, tmdb: 283428, imdb: 'tt39123061' };
const simklItem = { type: 'anime', title: 'Koori no Jouheki', ids };
const calls: Array<{ url: URL; init?: RequestInit }> = [];
let redirectStatus = 301;
let detailStatus = 200;
let unknownId = false;
async function upstreamFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'https://shinobu.test');
  calls.push({ url, init });
  if (url.pathname === '/redirect') {
    return new Response(null, {
      status: redirectStatus,
      headers: {
        Location: unknownId
          ? 'https://simkl.com'
          : `https://simkl.com/anime/${ids.simkl}/koori-no-jouheki`,
        'Retry-After': '2',
      },
    });
  }
  if (url.pathname === '/search/id') return Response.json([simklItem]);
  if (url.pathname === `/tv/${ids.simkl}`)
    return Response.json(simklItem, { status: detailStatus });
  if (url.hostname === 'api.ani.zip') {
    return Response.json({
      mappings: url.searchParams.has('tvdb_id')
        ? { anilist_id: ids.anilist, tvdb_id: ids.tvdb }
        : { anilist_id: ids.anilist },
    });
  }
  if (url.hostname === 'api.trakt.tv') {
    return Response.json([
      { type: 'show', show: { title: simklItem.title, ids: { ...ids, trakt: 123 } } },
    ]);
  }
  throw new Error(`Unexpected read: ${url.origin}${url.pathname}`);
}
// oxlint-disable-next-line no-restricted-imports
const { handleSimklPublicId } = await import('../../../worker/api/simkl-public-id');
mock.module('@/lib/http/client', () => ({
  httpFetch: (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith('/api/simkl/public-id')) {
      return handleSimklPublicId(
        new Request(new URL(String(input), 'https://shinobu.test'), init),
        upstreamFetch,
      );
    }
    return upstreamFetch(input, init);
  },
}));
const { cachedSimklAnimeIds, cachedTraktLookup } = await import('@/state/queries/mapping');
const { enrichExternalIds } = await import('./enrich');
const { clearProviderSession, setProviderSession, setProviderClientId } =
  await import('@/state/session/tokens');
const { clearTmdbToken } = await import('@/state/session/tmdb-token');
const globals = globalThis as { window?: unknown };
const oldWindow = globals.window;
const oldTmdb = process.env.EXPO_PUBLIC_TMDB_TOKEN;
const oldSimkl = process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;
process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = 'test-client';
globals.window = {};
afterAll(() => {
  globals.window = oldWindow;
  if (oldTmdb == null) delete process.env.EXPO_PUBLIC_TMDB_TOKEN;
  else process.env.EXPO_PUBLIC_TMDB_TOKEN = oldTmdb;
  if (oldSimkl == null) delete process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;
  else process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = oldSimkl;
  clearTmdbToken();
});
beforeEach(() => {
  store.clear();
  calls.length = 0;
  redirectStatus = 301;
  detailStatus = 200;
  unknownId = false;
  process.env.EXPO_PUBLIC_TMDB_TOKEN = '';
  clearTmdbToken();
});
function item(
  type: 'ANIME' | 'TV',
  externalIds: NormalizedMediaItem['externalIds'],
): NormalizedMediaItem {
  return {
    id: 'test',
    title: simklItem.title,
    type,
    externalIds,
    coverImage: '',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-12-11T00:00:00Z',
  };
}

for (const os of ['web', 'android']) {
  for (const session of ['none', 'v1', 'v2', 'trakt'] as const) {
    test(`${os}: real mapping restores log, diary and detail ids with ${session} session`, async () => {
      platform.OS = os;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      try {
        if (session === 'v1' || session === 'v2')
          setProviderSession('simkl', { accessToken: 'legacy' });
        if (session === 'trakt') {
          setProviderClientId('trakt', 'test-client');
          setProviderSession('trakt', { accessToken: 'trakt-token' });
        }
        const connected =
          session === 'trakt' ? (['serializd', 'trakt'] as const) : (['serializd'] as const);
        const enriched = await enrichExternalIds(
          client,
          item('ANIME', { anilist: ids.anilist }),
          connected,
        );
        expect(enriched.externalIds).toMatchObject({
          anilist: ids.anilist,
          tvdb: ids.tvdb,
          tmdb: ids.tmdb,
        });
        if (session === 'trakt') expect(enriched.externalIds.trakt).toBe(123);
        const diary = await cachedSimklAnimeIds(client, { anilist: ids.anilist });
        expect(diary).toMatchObject(ids);
        expect(calls.filter(({ url }) => url.pathname === '/redirect')).toHaveLength(1);
        expect(calls.filter(({ url }) => url.pathname === `/tv/${ids.simkl}`)).toHaveLength(1);
        const identity = await cachedTraktLookup(client, {
          source: 'tmdb',
          id: ids.tmdb,
          kind: 'show',
        });
        expect(identity?.externalIds).toMatchObject({ tvdb: ids.tvdb, imdb: ids.imdb });
        const tv = await enrichExternalIds(client, item('TV', identity!.externalIds), ['anilist']);
        expect(tv.externalIds.anilist).toBe(ids.anilist);
        expect(calls.filter(({ url }) => url.pathname === `/tv/${ids.simkl}`)).toHaveLength(1);
        if (session === 'v2') {
          setProviderSession('simkl', { accessToken: 'v2-token', refreshToken: 'refresh-token' });
          const reconnected = await enrichExternalIds(
            client,
            item('ANIME', { anilist: ids.anilist }),
            connected,
          );
          expect(reconnected.externalIds).toMatchObject({ tvdb: ids.tvdb, tmdb: ids.tmdb });
          expect(await cachedSimklAnimeIds(client, { anilist: ids.anilist })).toMatchObject(ids);
          expect(
            (await cachedTraktLookup(client, { source: 'tmdb', id: ids.tmdb, kind: 'show' }))
              ?.externalIds,
          ).toMatchObject(ids);
          expect(calls.filter(({ url }) => url.pathname === '/search/id')).toHaveLength(2);
          clearProviderSession('simkl');
          expect(await cachedSimklAnimeIds(client, { anilist: ids.anilist })).toMatchObject(ids);
        } else {
          expect(calls.some(({ url }) => url.pathname === '/search/id')).toBe(false);
        }
        for (const { url, init } of calls) {
          expect(['GET', 'HEAD']).toContain(init?.method ?? 'GET');
          if (url.pathname === '/redirect') {
            expect(init).toMatchObject({ method: 'HEAD', redirect: 'manual', credentials: 'omit' });
            expect(new Headers(init?.headers).has('Authorization')).toBe(false);
          }
          if (url.pathname === '/search/id')
            expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer v2-token');
        }
      } finally {
        client.clear();
      }
    });
  }
}

test('public misses and transient failures can be retried without storing a false identity', async () => {
  platform.OS = 'web';
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    redirectStatus = 429;
    expect(await cachedSimklAnimeIds(client, { anilist: ids.anilist })).toBeNull();
    expect(client.getQueryCache().getAll()[0]?.state.status).toBe('error');
    redirectStatus = 301;
    detailStatus = 503;
    expect(await cachedSimklAnimeIds(client, { anilist: ids.anilist })).toBeNull();
    detailStatus = 200;
    expect(await cachedSimklAnimeIds(client, { anilist: ids.anilist })).toMatchObject(ids);
    unknownId = true;
    expect(await cachedSimklAnimeIds(client, { anilist: 999999999 })).toBeNull();
  } finally {
    client.clear();
  }
});
