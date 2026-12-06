import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, mock, test } from 'bun:test';

import type { AniZipEpisodeMap, AniZipIds } from '@/lib/providers/mapping/anizip';
import type { SeasonLayout } from '@/lib/providers/mapping/season-layout';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { LogMediaVariables } from './fan-out';
import type { WriteAdapter } from '@/lib/providers/types';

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
const emptyResponse = async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}');
let httpHandler = emptyResponse;
mock.module('@/lib/http/client', () => ({
  httpFetch: (input: RequestInfo | URL, init?: RequestInit) => httpHandler(input, init),
}));
let serializdHandler = emptyResponse;
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdFetch: (input: RequestInfo | URL, init?: RequestInit) => serializdHandler(input, init),
  serializdBaseUrl: 'https://api.test',
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

let episodeMap: AniZipEpisodeMap | null = null;
let seasonLayout: SeasonLayout | null = null;
let prequel: { id: number; episodes: number } | 'none' | null = null;
let prequelIds: AniZipIds | null = null;
let prequelMap: AniZipEpisodeMap | null = null;
let prequelTmdb: number | null = null;
let courIds = new Map<number, AniZipIds>();
let courMaps = new Map<number, AniZipEpisodeMap>();
let laterCours = new Map<number, number[]>();
const mappingCalls: string[] = [];

mock.module('@/state/queries/mapping', () => ({
  cachedAniZipIds: (_client: unknown, lookup: { anilistId?: number }) =>
    Promise.resolve(courIds.get(lookup.anilistId ?? -1) ?? prequelIds),
  cachedAniListFilmId: () => Promise.resolve(null),
  cachedAniListIdByTitle: () => Promise.resolve(null),
  cachedTraktLookup: () => Promise.resolve(null),
  cachedTraktTextSearch: () => Promise.resolve(null),
  // Unreachable from the log path, but `mock.module` is process-wide and Up
  // Next's Letterboxd release resolve imports it by name.
  cachedTmdbMovieIdByTitle: () => Promise.resolve(null),
  cachedAniZipEpisodeMap: (_client: unknown, anilistId: number) => {
    mappingCalls.push(`episode-map:${anilistId}`);
    return Promise.resolve(
      courMaps.get(anilistId) ??
        (prequel !== 'none' && anilistId === prequel?.id ? prequelMap : episodeMap),
    );
  },
  cachedSeasonLayout: (_client: unknown, ids: Record<string, number>) => {
    mappingCalls.push(`season-layout:${JSON.stringify(ids)}`);
    return Promise.resolve(seasonLayout);
  },
  cachedAniListPrequel: () => Promise.resolve(prequel),
  cachedSimklAnimeIds: () => Promise.resolve(null),
  cachedTmdbAnimeMatch: () => Promise.resolve(null),
  cachedAniListLaterCours: (_client: unknown, anilistId: number) =>
    Promise.resolve(laterCours.get(anilistId) ?? []),
  cachedTmdbTvIdByTvdb: () => Promise.resolve(prequelTmdb),
}));

const {
  invalidateAfterLog,
  logAdapters,
  planLogWrite,
  simklLogAdapter,
  withMappingSkips,
  withUnconfirmed,
  withUnread,
} = await import('./use-log-media');
const { fanOutLog } = await import('./fan-out');
const { manualLinkForOutcome, splitSkippedOutcomes } = await import('./manual-write-links');
const { traktQueryKeys } = await import('@/state/queries/trakt');
const { anilistQueryKeys } = await import('@/state/queries/anilist');
const { serializdQueryKeys } = await import('@/state/queries/serializd');

test('a whole-series Letterboxd confirmation reaches only its diary adapter, with no episode payload', async () => {
  const item: NormalizedMediaItem = {
    id: 'letterboxd-beast-boy-lone-wolf',
    title: 'Beast Boy: Lone Wolf',
    coverImage: '',
    type: 'MOVIE',
    tmdbTvVariant: 228880,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { letterboxd: 'beast-boy-lone-wolf' },
  };
  const plan = await planLogWrite(client(), { item }, [
    'simkl',
    'trakt',
    'anilist',
    'serializd',
    'letterboxd',
  ]);
  const deliveries: LogMediaVariables[] = [];
  const result = await fanOutLog(
    {
      letterboxd: async (variables) => {
        deliveries.push(variables);
        return { status: 'ok' };
      },
    },
    plan.writeTargets,
    plan.variables,
  );
  expect(result.succeeded).toEqual(['letterboxd']);
  expect(result.outcomes).toEqual([{ provider: 'letterboxd', status: 'ok' }]);
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].item.externalIds).toEqual({ letterboxd: 'beast-boy-lone-wolf' });
  expect(deliveries[0].episodes).toBeUndefined();
  expect(deliveries[0].entryEpisodes).toBeUndefined();
});

test('a Letterboxd film the member page already shows is logged again as a rewatch', async () => {
  const { connectLetterboxd } = await import('@/state/session/letterboxd');
  const { letterboxdFilmWatchQuery } = await import('@/state/queries/letterboxd');
  connectLetterboxd('glptest');
  const item: NormalizedMediaItem = {
    id: 'letterboxd-inception',
    title: 'Inception',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { letterboxd: 'inception' },
  };
  const queryClient = client();
  queryClient.setQueryData(letterboxdFilmWatchQuery('glptest', item).queryKey, {
    ...item,
    currentProgress: 1,
  });
  const plan = await planLogWrite(queryClient, { item }, ['letterboxd']);
  expect(plan.writeTargets).toEqual(['letterboxd']);
  expect(plan.variables.rewatch).toBe(true);
  store.clear();
});

test('a manga chapter range costs the entry read and one save at its last chapter', async () => {
  const { setProviderSession } = await import('@/state/session/tokens');
  setProviderSession('anilist', { accessToken: 'tok' });
  const item: NormalizedMediaItem = {
    id: 'anilist-100',
    title: 'Paper Moon Couriers',
    coverImage: '',
    type: 'MANGA',
    currentProgress: 5,
    progressUnit: 'chapter',
    lastUpdated: '',
    externalIds: { anilist: 100 },
  };
  const media = {
    type: 'MANGA',
    episodes: null,
    chapters: null,
    mediaListEntry: { status: 'CURRENT', progress: 5, repeat: 0 },
  };
  const sent: { query: string; variables: unknown }[] = [];
  httpHandler = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: unknown };
    sent.push(body);
    return Response.json(
      body.query.includes('SaveMediaListEntry')
        ? { data: { SaveMediaListEntry: { id: 1 } } }
        : { data: { Media: media } },
    );
  };
  const queryClient = client();
  seedAniList(queryClient, 100, { status: 'CURRENT', progress: 5 });

  const plan = await planLogWrite(queryClient, { item, entryEpisodes: [6, 7, 8, 9, 10, 11, 12] }, [
    'anilist',
  ]);
  const report = await fanOutLog(logAdapters(queryClient), plan.writeTargets, plan.variables);

  expect(plan.rewatch).toBe(false);
  expect(report.succeeded).toEqual(['anilist']);
  expect(sent.map(({ query }) => query.includes('SaveMediaListEntry'))).toEqual([false, true]);
  expect(sent[1]?.variables).toEqual({ mediaId: 100, status: 'CURRENT', progress: 12 });
});

/**
 * Real Dan Da Dan S2 data: ani.zip maps the entry's 1..12 to TVDB S02E01..12,
 * absolute 13..24 — while Trakt *and* TMDB both hold one continuous
 * 24-episode season. So episode 3 of this entry is S01E15 on both trackers,
 * not S02E03 (docs/solutions/anizip-tvdb-seasons-vs-tracker-seasons.md).
 */
function sequelMap(): AniZipEpisodeMap {
  return new Map(
    Array.from({ length: 12 }, (_, index) => [
      index + 1,
      { season: 2, number: index + 1, absolute: index + 13 },
    ]),
  );
}

function tenEpisodes(season: number): AniZipEpisodeMap {
  return new Map(
    Array.from({ length: 10 }, (_, index) => [index + 1, { season, number: index + 1 }]),
  );
}

const ONE_CONTINUOUS_SEASON: SeasonLayout = [{ season: 1, episodeCount: 24 }];

function animeSeries(overrides: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem {
  return {
    id: 'anilist-185660',
    title: 'Dan Da Dan Season 2',
    coverImage: '',
    type: 'ANIME',
    currentProgress: 2,
    totalEpisodes: 12,
    progressUnit: 'episode',
    lastUpdated: '2026-07-26T00:00:00.000Z',
    externalIds: { anilist: 185660, trakt: 999, tvdb: 432832, tmdb: 240411 },
    ...overrides,
  };
}

function client(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
}

function seedTrakt(queryClient: QueryClient, traktId: number, keys: string[]) {
  queryClient.setQueryData(traktQueryKeys.showProgress(traktId), {
    watchedKeys: new Set(keys),
  });
}

function seedAniList(
  queryClient: QueryClient,
  mediaId: number,
  entry: { status: string; progress: number } | null,
) {
  queryClient.setQueryData(anilistQueryKeys.entryState(mediaId), {
    episodes: 12,
    entry,
  });
}

function recordingAdapters(seen: Map<ProviderId, LogMediaVariables>) {
  const make =
    (provider: ProviderId): WriteAdapter<LogMediaVariables> =>
    (variables) => {
      seen.set(provider, variables);
      return Promise.resolve({ status: 'ok' as const });
    };
  return {
    trakt: make('trakt'),
    anilist: make('anilist'),
    serializd: make('serializd'),
    letterboxd: make('letterboxd'),
    simkl: make('simkl'),
  };
}

beforeEach(() => {
  episodeMap = sequelMap();
  seasonLayout = ONE_CONTINUOUS_SEASON;
  prequel = null;
  prequelIds = null;
  prequelMap = null;
  prequelTmdb = null;
  courIds = new Map();
  courMaps = new Map();
  laterCours = new Map();
  mappingCalls.length = 0;
  store.clear();
  httpHandler = emptyResponse;
});

describe('planLogWrite — entry → canonical translation (plan 0027 U3)', () => {
  test.each([
    { name: 'matching TVDB', tvdb: 432832, tmdb: null, targetTvdb: 432832, maps: true },
    {
      name: 'matching TVDB-to-TMDB lookup',
      tvdb: 432832,
      tmdb: 240411,
      targetTvdb: undefined,
      maps: true,
    },
    { name: 'a different show', tvdb: 78857, tmdb: null, targetTvdb: 432832, maps: false },
    {
      name: 'an unresolved identity',
      tvdb: undefined,
      tmdb: null,
      targetTvdb: undefined,
      maps: false,
    },
  ])(
    'a missing sequel table borrows its prequel only with $name',
    async ({ tvdb, tmdb, targetTvdb, maps }) => {
      episodeMap = null;
      prequel = { id: 20, episodes: 12 };
      prequelIds = { tvdb };
      prequelTmdb = tmdb;
      prequelMap = new Map(
        Array.from({ length: 12 }, (_, i) => [
          i + 1,
          {
            season: 1,
            number: i + 1,
            absolute: i + 1,
          },
        ]),
      );
      const item = animeSeries({
        externalIds: { anilist: 185660, tvdb: targetTvdb, tmdb: 240411 },
      });
      const plan = await planLogWrite(client(), { item, entryEpisodes: [3] }, ['serializd']);
      expect(plan.variables.episodes).toEqual(maps ? [{ season: 1, number: 15 }] : undefined);
      expect(plan.mappingSkips.has('serializd')).toBe(!maps);
    },
  );

  test.each([
    { name: 'an empty ani.zip table', map: new Map() as AniZipEpisodeMap, maps: true },
    { name: 'a failed ani.zip read', map: null, maps: false },
  ])('a first series counts from S1E1 only after $name', async ({ map, maps }) => {
    episodeMap = map;
    prequel = 'none';
    const item = animeSeries({ externalIds: { anilist: 203275, tmdb: 328010 } });
    const plan = await planLogWrite(client(), { item, entryEpisodes: [1, 2] }, ['serializd']);
    expect(plan.variables.episodes).toEqual(
      maps
        ? [
            { season: 1, number: 1 },
            { season: 1, number: 2 },
          ]
        : undefined,
    );
    expect(plan.mappingSkips.has('serializd')).toBe(!maps);
  });

  test('a sequel entry writes the tracker’s own numbering while AniList keeps entry progress', async () => {
    const queryClient = client();
    const item = animeSeries();
    seedTrakt(queryClient, 999, []);
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'trakt',
      'anilist',
    ]);

    expect(plan.targets).toEqual(['trakt', 'anilist']);
    expect(plan.mappingSkips.size).toBe(0);
    expect(plan.variables.episodes).toEqual([{ season: 1, number: 15 }]);
    expect(plan.variables.entryEpisodes).toEqual([3]);
    expect(plan.variables.episode).toBeUndefined();

    const seen = new Map<ProviderId, LogMediaVariables>();
    await fanOutLog(recordingAdapters(seen), plan.writeTargets, plan.variables);

    expect(seen.get('trakt')?.episodes).toEqual([{ season: 1, number: 15 }]);
    expect(seen.get('anilist')?.entryEpisodes).toEqual([3]);
  });

  test('an unmappable entry skips Trakt and Serializd with a reason, AniList still writes', async () => {
    episodeMap = null;
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'trakt',
      'anilist',
      'serializd',
    ]);

    expect([...plan.mappingSkips.keys()]).toEqual(['trakt', 'serializd']);
    expect(plan.variables.episodes).toBeUndefined();
    expect(plan.variables.entryEpisodes).toEqual([3]);

    const seen = new Map<ProviderId, LogMediaVariables>();
    const result = await fanOutLog(
      withMappingSkips(recordingAdapters(seen), plan.mappingSkips),
      plan.writeTargets,
      plan.variables,
    );

    expect(seen.has('trakt')).toBe(false);
    expect(seen.has('serializd')).toBe(false);
    expect(seen.get('anilist')?.entryEpisodes).toEqual([3]);
    expect(result.succeeded).toEqual(['anilist']);
    expect(result.failed).toEqual([]);
    expect(result.outcomes[0]).toMatchObject({ provider: 'trakt', status: 'skipped' });
    expect((result.outcomes[0] as { reason: string }).reason).toBeTruthy();

    const { reconcileSkipped, reasonedSkips } = splitSkippedOutcomes(result.outcomes);
    expect(reconcileSkipped).toEqual([]);
    expect(reasonedSkips.map((skip) => skip.provider)).toEqual(['trakt', 'serializd']);
    for (const skip of reasonedSkips) {
      expect(manualLinkForOutcome(skip, item)).toBeTruthy();
    }
  });

  test('an AniList-only user never fetches the ~1 MB episode map', async () => {
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, ['anilist']);

    expect(mappingCalls).toEqual([]);
    expect(plan.targets).toEqual(['anilist']);
    expect(plan.mappingSkips.size).toBe(0);
    expect(plan.variables.entryEpisodes).toEqual([3]);
    expect(plan.variables.episodes).toBeUndefined();
  });

  test('an anime film never attempts translation', async () => {
    const queryClient = client();
    const item = animeSeries({ isFilm: true, totalEpisodes: undefined });

    const plan = await planLogWrite(queryClient, { item }, ['trakt', 'anilist']);

    expect(mappingCalls).toEqual([]);
    expect(plan.variables.episodes).toBeUndefined();
    expect(plan.variables.entryEpisodes).toBeUndefined();
  });

  test('a one-episode entry filed as a TMDB movie plans a film log', async () => {
    courIds = new Map([[256, { anilist: 256, tmdb: 37910 }]]);
    const queryClient = client();
    const item: NormalizedMediaItem = {
      id: 'anilist-256',
      title: 'Voices of a Distant Star',
      coverImage: '',
      type: 'ANIME',
      totalEpisodes: 1,
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: { anilist: 256 },
    };

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [1] }, [
      'anilist',
      'letterboxd',
    ]);

    expect(plan.targets).toEqual(['anilist', 'letterboxd']);
    expect(plan.variables.item.isFilm).toBe(true);
    expect(plan.variables.entryEpisodes).toBeUndefined();
    expect(plan.variables.episodes).toBeUndefined();
  });

  test('a canonical later season with no AniList cour skips AniList with a reason', async () => {
    const queryClient = client();
    const item: NormalizedMediaItem = {
      id: 'trakt-42',
      title: 'A Live-Action Show',
      coverImage: '',
      type: 'TV',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '2026-07-26T00:00:00.000Z',
      externalIds: { trakt: 42, tmdb: 42, anilist: 7 },
    };
    seedTrakt(queryClient, 42, []);

    const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 2, number: 3 }] }, [
      'trakt',
      'anilist',
    ]);

    expect(plan.targets).toEqual(['trakt', 'anilist']);
    expect(plan.mappingSkips.get('anilist')).toBe(
      'Could not find the AniList entry for this season',
    );
    expect(mappingCalls).toEqual([]);
    expect(plan.variables.episodes).toEqual([{ season: 2, number: 3 }]);
  });
  test.each(['mapped', 'missing-map', 'missing-mal'] as const)(
    'a later TMDB season resolves its cour safely: %s',
    async (mapping) => {
      courIds = new Map([
        [120377, { anilist: 120377, tvdb: 384541, mal: 42310 }],
        [195539, { anilist: 195539, tvdb: 384541, mal: 61990 }],
      ]);
      courMaps = new Map([
        [120377, tenEpisodes(1)],
        [195539, tenEpisodes(2)],
      ]);
      laterCours = new Map([[120377, [195539]]]);
      const item: NormalizedMediaItem = {
        id: 'tmdb-tv-105248',
        title: 'Cyberpunk: Edgerunners',
        coverImage: '',
        type: 'TV',
        currentProgress: 10,
        progressUnit: 'episode',
        lastUpdated: '',
        externalIds: { tmdb: 105248, tvdb: 384541, anilist: 120377, simkl: 1 },
      };
      if (mapping === 'missing-map') courMaps.set(195539, new Map());
      if (mapping === 'missing-mal') courIds.set(195539, { anilist: 195539, tvdb: 384541 });
      const queryClient = client();
      seedAniList(queryClient, 195539, { status: 'CURRENT', progress: 2 });

      const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 2, number: 3 }] }, [
        'anilist',
        'simkl',
      ]);

      const deliveries = new Map<ProviderId, LogMediaVariables>();
      const result = await fanOutLog(
        withMappingSkips(recordingAdapters(deliveries), plan.mappingSkips),
        plan.writeTargets,
        plan.variables,
      );
      if (mapping !== 'mapped') {
        expect(deliveries.has('simkl')).toBe(false);
        expect(result.outcomes).toContainEqual({
          provider: 'simkl',
          status: 'skipped',
          reason: 'Could not resolve a cour-specific Simkl identity for these episodes',
        });
        return;
      }
      expect(plan.targets).toEqual(['anilist', 'simkl']);
      expect(plan.variables.item.type).toBe('ANIME');
      expect(plan.variables.item.externalIds).toEqual({
        tmdb: 105248,
        tvdb: 384541,
        anilist: 195539,
        mal: 61990,
      });
      expect(plan.variables.entryEpisodes).toEqual([3]);
      expect(plan.variables.episodes).toEqual([{ season: 2, number: 3 }]);
    },
  );
});

const courTable = (season: number, offset: number): AniZipEpisodeMap =>
  new Map(
    Array.from({ length: 24 }, (_, index) => [
      index + 1,
      { season, number: index + 1, absolute: offset + index + 1 },
    ]),
  );

describe('a later cour that TMDB files under season 1', () => {
  beforeEach(() => {
    courIds = new Map([
      [161645, { anilist: 161645, tvdb: 431162, tmdb: 220542, mal: 54492 }],
      [176301, { anilist: 176301, tvdb: 431162, tmdb: 220542, mal: 58514 }],
    ]);
    courMaps = new Map([
      [161645, courTable(1, 0)],
      [176301, courTable(2, 24)],
    ]);
    laterCours = new Map([[161645, [176301]]]);
  });

  test.each([
    { from: 'the cour’s own page', anilist: 176301 },
    { from: 'the TMDB show', anilist: 161645 },
  ])('S1E29 from $from logs episode 5 of the second cour', async ({ anilist }) => {
    const item = animeSeries({
      id: `anilist-${anilist}`,
      title: 'The Apothecary Diaries',
      totalEpisodes: 24,
      externalIds: { anilist, tmdb: 220542, tvdb: 431162 },
    });
    const queryClient = client();
    seedAniList(queryClient, 176301, { status: 'CURRENT', progress: 4 });

    const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 1, number: 29 }] }, [
      'anilist',
      'serializd',
    ]);

    expect(plan.variables.item.externalIds.anilist).toBe(176301);
    expect(plan.variables.entryEpisodes).toEqual([5]);
    expect(plan.variables.episodes).toEqual([{ season: 1, number: 29 }]);
  });

  test('a season-one log with no AniList or Simkl connected never fetches the episode map', async () => {
    const item = animeSeries({ externalIds: { anilist: 161645, tmdb: 220542, tvdb: 431162 } });

    await planLogWrite(client(), { item, episodes: [{ season: 1, number: 29 }] }, ['trakt']);

    expect(mappingCalls).toEqual([]);
  });

  test('the cour’s own page keeps its Simkl and MAL ids when ani.zip has no MAL id', async () => {
    courIds.set(176301, { anilist: 176301, tvdb: 431162, tmdb: 220542 });
    const item = animeSeries({
      id: 'anilist-176301',
      externalIds: { anilist: 176301, tmdb: 220542, tvdb: 431162, mal: 58514, simkl: 9 },
    });

    const plan = await planLogWrite(client(), { item, episodes: [{ season: 1, number: 29 }] }, [
      'simkl',
    ]);

    expect(plan.variables.item.externalIds).toEqual(item.externalIds);
    expect(plan.mappingSkips.has('simkl')).toBe(false);
  });

  test('a TMDB show whose own entry owns the batch takes the MAL id from ani.zip', async () => {
    courMaps.set(161645, courTable(2, 0));
    const item = animeSeries({
      type: 'TV',
      externalIds: { anilist: 161645, tmdb: 220542, tvdb: 431162 },
    });

    const plan = await planLogWrite(client(), { item, episodes: [{ season: 2, number: 5 }] }, [
      'simkl',
    ]);

    expect(plan.variables.item.externalIds.mal).toBe(54492);
    expect(plan.mappingSkips.has('simkl')).toBe(false);
  });

  test('a first-cour episode keeps the show’s own entry and ids', async () => {
    const item = animeSeries({
      id: 'anilist-161645',
      externalIds: { anilist: 161645, tmdb: 220542, tvdb: 431162, simkl: 1 },
    });
    const queryClient = client();
    seedAniList(queryClient, 161645, { status: 'CURRENT', progress: 4 });

    const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 1, number: 5 }] }, [
      'anilist',
    ]);

    expect(plan.variables.item.externalIds).toEqual(item.externalIds);
    expect(plan.variables.entryEpisodes).toEqual([5]);
  });
});

describe('the Simkl leg of the log fan-out (plan 0034 U6)', () => {
  test('an entry-domain anime log checks the map before writing to Simkl', async () => {
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'anilist',
      'simkl',
    ]);

    expect(mappingCalls).toEqual(['episode-map:185660']);
    expect(plan.targets).toEqual(['anilist', 'simkl']);
    expect(plan.variables.entryEpisodes).toEqual([3]);

    const seen = new Map<ProviderId, LogMediaVariables>();
    await fanOutLog(recordingAdapters(seen), plan.writeTargets, plan.variables);
    expect(seen.get('simkl')?.entryEpisodes).toEqual([3]);
    const entries: unknown[] = [];
    const adapter = simklLogAdapter(queryClient, (entry) => {
      entries.push(entry);
      return Promise.resolve({ status: 'ok' as const });
    });
    await adapter(plan.variables);
    expect(mappingCalls).toEqual(['episode-map:185660']);
    expect(entries[0]).toMatchObject({ entryEpisodes: [3], episodeMap: null });
  });

  test('a translation miss skips Trakt with a reason while Simkl still writes the entry batch', async () => {
    seasonLayout = null;
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'trakt',
      'anilist',
      'simkl',
    ]);

    expect([...plan.mappingSkips.keys()]).toEqual(['trakt']);

    const seen = new Map<ProviderId, LogMediaVariables>();
    const result = await fanOutLog(
      withMappingSkips(recordingAdapters(seen), plan.mappingSkips),
      plan.writeTargets,
      plan.variables,
    );
    expect(seen.has('trakt')).toBe(false);
    expect(seen.get('simkl')?.entryEpisodes).toEqual([3]);
    expect(result.succeeded).toEqual(['anilist', 'simkl']);
  });

  test('a canonically-numbered anime batch reaches the adapter with the ani.zip table', async () => {
    const queryClient = client();
    const item = animeSeries();

    const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 2, number: 3 }] }, [
      'simkl',
    ]);

    expect(plan.variables.entryEpisodes).toBeUndefined();
    expect(plan.variables.episodes).toEqual([{ season: 2, number: 3 }]);

    const entries: Array<{ episodeMap?: unknown }> = [];
    const adapter = simklLogAdapter(queryClient, (entry) => {
      entries.push(entry);
      return Promise.resolve({ status: 'ok' as const });
    });
    await adapter(plan.variables);

    expect(mappingCalls).toEqual(['episode-map:185660']);
    expect(entries[0]).toMatchObject({ episodes: [{ season: 2, number: 3 }] });
    expect(entries[0].episodeMap).toBe(episodeMap);
  });

  test('a season-1 canonical anime batch keeps its entry reading and needs no table', async () => {
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, episodes: [{ season: 1, number: 3 }] }, [
      'anilist',
      'simkl',
    ]);

    expect(plan.variables.entryEpisodes).toEqual([3]);

    const entries: Array<{ episodeMap?: unknown }> = [];
    const adapter = simklLogAdapter(queryClient, (entry) => {
      entries.push(entry);
      return Promise.resolve({ status: 'ok' as const });
    });
    await adapter(plan.variables);
    expect(mappingCalls).toEqual([]);
    expect(entries[0]).toMatchObject({ entryEpisodes: [3], episodeMap: null });
  });

  test('an entry Simkl cannot build is skipped on its own and never queued', async () => {
    const item: NormalizedMediaItem = {
      id: 'letterboxd-inception',
      title: 'Inception',
      coverImage: '',
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: {},
    };
    const calls: unknown[] = [];
    const adapter = simklLogAdapter(client(), (entry) => {
      calls.push(entry);
      return Promise.resolve({ status: 'ok' as const });
    });

    const result = await adapter({ item });

    expect(calls).toHaveLength(0);
    expect(result).toMatchObject({
      status: 'skipped',
      reason: expect.stringContaining('no Simkl-resolvable id'),
    });
  });
});

describe('planLogWrite — reconcile across both domains (plan 0027 U4)', () => {
  test('early-season history does not satisfy a later-episode intent', async () => {
    const queryClient = client();
    const item = animeSeries();
    seedTrakt(queryClient, 999, ['1-1', '1-2', '1-3']);
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 2 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'trakt',
      'anilist',
    ]);

    expect(plan.skipped).toEqual([]);
    expect(plan.writeTargets).toEqual(['trakt', 'anilist']);
    expect(plan.rewatch).toBe(false);
  });

  test('an unmappable batch with AniList at parity still rewatches AniList alone', async () => {
    episodeMap = null;
    const queryClient = client();
    const item = animeSeries();
    seedAniList(queryClient, 185660, { status: 'CURRENT', progress: 3 });

    const plan = await planLogWrite(queryClient, { item, entryEpisodes: [3] }, [
      'trakt',
      'anilist',
    ]);

    expect(plan.rewatch).toBe(true);
    expect(plan.skipped).toEqual([]);
    expect(plan.writeTargets).toEqual(['trakt', 'anilist']);
    expect(plan.mappingSkips.has('trakt')).toBe(true);

    const seen = new Map<ProviderId, LogMediaVariables>();
    const result = await fanOutLog(
      withMappingSkips(recordingAdapters(seen), plan.mappingSkips),
      plan.writeTargets,
      plan.variables,
    );
    expect(seen.get('anilist')?.rewatch).toBe(true);
    expect(result.succeeded).toEqual(['anilist']);
  });

  test('a provider without a watch-state read does not turn a rewatch into a catch-up', async () => {
    const queryClient = client();
    const item: NormalizedMediaItem = {
      id: 'trakt-1',
      title: 'Inception',
      coverImage: '',
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      externalIds: { trakt: 1, tmdb: 27205 },
    };
    queryClient.setQueryData(traktQueryKeys.watchedMovies(), [item]);

    const plan = await planLogWrite(queryClient, { item }, ['trakt', 'simkl']);

    expect(plan.rewatch).toBe(true);
    expect(plan.skipped).toEqual([]);
    expect(plan.writeTargets).toEqual(['trakt', 'simkl']);
  });
});

async function connectTrakt() {
  const { setProviderClientId, setProviderClientSecret, setProviderSession } =
    await import('@/state/session/tokens');
  setProviderSession('trakt', { accessToken: 'tok' });
  setProviderClientId('trakt', 'cid');
  setProviderClientSecret('trakt', 'secret');
}

describe('planLogWrite — a retry reads fresh watch state (plan 014)', () => {
  const inception: NormalizedMediaItem = {
    id: 'trakt-1',
    title: 'Inception',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { trakt: 1, tmdb: 27205 },
  };

  test('a first watch that landed but reported failure is not sent again', async () => {
    await connectTrakt();
    const queryClient = client();
    let watched: unknown[] = [];
    let posts = 0;
    httpHandler = async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && url.includes('/sync/history')) {
        posts += 1;
        watched = [
          {
            plays: 1,
            last_watched_at: '2026-11-01T00:00:00.000Z',
            last_updated_at: '2026-11-01T00:00:00.000Z',
            movie: { title: 'Inception', year: 2010, ids: { trakt: 1, tmdb: 27205 } },
          },
        ];
        return new Response('', { status: 504 });
      }
      if (url.includes('/sync/watched/movies')) return Response.json(watched);
      return new Response('{}');
    };

    const first = await planLogWrite(queryClient, { item: inception }, ['trakt']);
    const report = await fanOutLog(logAdapters(queryClient), first.writeTargets, first.variables);
    expect(report.failed).toEqual(['trakt']);
    invalidateAfterLog(queryClient, first.item, report.succeeded, first.skipped);

    const retry = await planLogWrite(
      queryClient,
      { item: inception, providers: report.failed, retryOf: { rewatch: first.rewatch } },
      ['trakt'],
    );

    expect(retry.skipped).toEqual(['trakt']);
    expect(retry.writeTargets).toEqual([]);
    expect(retry.variables).not.toHaveProperty('retryOf');
    expect(posts).toBe(1);
  });

  const tmdbShow: NormalizedMediaItem = {
    id: 'tmdb-1399',
    title: 'Game of Thrones',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: { tmdb: 1399 },
  };

  test.each([
    ['its read fails', { item: inception }],
    ['it has no Trakt id to read by', { item: tmdbShow, episodes: [{ season: 1, number: 1 }] }],
  ])('a retried target is reported, not sent again, when %s', async (_, intent) => {
    await connectTrakt();
    const queryClient = client();
    queryClient.setQueryData(traktQueryKeys.watchedMovies(), []);
    let posts = 0;
    httpHandler = async (_input, init) => {
      if (init?.method === 'POST') posts += 1;
      return new Response('', { status: 503 });
    };

    const retry = await planLogWrite(
      queryClient,
      { ...intent, providers: ['trakt'], retryOf: { rewatch: false } },
      ['trakt'],
    );
    const report = await fanOutLog(
      withUnconfirmed(logAdapters(queryClient), retry.unconfirmed),
      retry.writeTargets,
      retry.variables,
    );

    expect(retry.unconfirmed).toEqual(['trakt']);
    expect(report.failed).toEqual(['trakt']);
    expect(manualLinkForOutcome(report.outcomes[0], intent.item)).not.toBeNull();
    expect(posts).toBe(0);
  });

  const sentAt = Date.parse('2026-11-01T00:00:00Z');
  const firstSend = { at: sentAt, backdate: sentAt };
  const diaryEntry = {
    showId: 1399,
    episodeNumber: 1,
    seasonName: 'Season 1',
    dateAdded: '2026-11-01T00:00:02Z',
    backdate: '2026-11-01T00:00:01Z',
  };

  test.each<[string, (typeof diaryEntry)[], ProviderId[], ProviderId[]]>([
    [
      'sent again when its diary has no entry since the send',
      [{ ...diaryEntry, dateAdded: '2026-10-01T00:00:00Z', backdate: '2026-10-01T00:00:00Z' }],
      ['serializd'],
      [],
    ],
    ['skipped when its diary has an entry since the send', [diaryEntry], [], ['serializd']],
  ])('a Serializd retry is %s', async (_, reviews, writeTargets, skipped) => {
    const { setProviderSession } = await import('@/state/session/tokens');
    setProviderSession('serializd', { accessToken: 'tok', username: 'glp' });
    serializdHandler = async (input) =>
      String(input).includes('/diary')
        ? Response.json({ reviews, totalPages: 1 })
        : new Response('', { status: 404 });

    const retry = await planLogWrite(
      client(),
      {
        item: tmdbShow,
        episodes: [{ season: 1, number: 1 }],
        providers: ['serializd'],
        retryOf: { rewatch: false, unanswered: ['serializd'], firstSend },
      },
      ['serializd'],
    );
    serializdHandler = emptyResponse;

    expect(retry.unconfirmed).toEqual([]);
    expect(retry.writeTargets).toEqual(writeTargets);
    expect(retry.skipped).toEqual(skipped);
  });

  test('a Serializd diary read that another log cancels reads the page again', async () => {
    const { setProviderSession } = await import('@/state/session/tokens');
    setProviderSession('serializd', { accessToken: 'tok', username: 'glp' });
    let reads = 0;
    const firstRead = Promise.withResolvers<void>();
    serializdHandler = async (input) => {
      if (!String(input).includes('/diary')) return new Response('', { status: 404 });
      reads += 1;
      firstRead.resolve();
      return reads === 1
        ? new Promise<Response>(() => {})
        : Response.json({ reviews: [diaryEntry], totalPages: 1 });
    };

    const queryClient = client();
    const head = serializdQueryKeys.diaryHead('glp');
    queryClient.setQueryData(head, { entries: [], totalPages: 1 });
    await queryClient.invalidateQueries({ queryKey: head, refetchType: 'none' });
    const planned = planLogWrite(
      queryClient,
      { item: tmdbShow, episodes: [{ season: 1, number: 1 }], providers: ['serializd'] },
      ['serializd'],
    );
    await firstRead.promise;
    await invalidateAfterLog(queryClient, tmdbShow, ['serializd']);
    const plan = await planned;
    serializdHandler = emptyResponse;

    expect(reads).toBe(2);
    expect(plan.rewatch).toBe(true);
  });

  test('a rewatch retry stays a rewatch when no target can be read', async () => {
    const plan = await planLogWrite(
      client(),
      { item: inception, providers: ['simkl'], retryOf: { rewatch: true } },
      ['simkl'],
    );

    expect(plan.writeTargets).toEqual(['simkl']);
    expect(plan.unconfirmed).toEqual([]);
    expect(plan.variables.rewatch).toBe(true);
  });

  test('a replay sends a target that never left the device, even when its watch state cannot be read', async () => {
    const plan = await planLogWrite(
      client(),
      {
        item: inception,
        providers: ['simkl'],
        retryOf: { rewatch: false, unsent: ['simkl'] },
        replay: 'r1',
      },
      ['simkl'],
    );

    expect(plan.writeTargets).toEqual(['simkl']);
    expect(plan.unconfirmed).toEqual([]);
  });

  test('a replay writes no target whose watch-state read gets no answer, and still writes the others', async () => {
    await connectTrakt();
    httpHandler = async () => {
      throw new TypeError('Network request failed');
    };
    const sent: string[] = [];
    const adapter = (provider: string) => async () => {
      sent.push(provider);
      return { status: 'ok' } as const;
    };

    const plan = await planLogWrite(
      client(),
      {
        item: inception,
        providers: ['trakt', 'simkl'],
        retryOf: { rewatch: false, unsent: ['trakt', 'simkl'] },
        replay: 'r1',
      },
      ['trakt', 'simkl'],
    );
    const report = await fanOutLog(
      withUnread({ trakt: adapter('trakt'), simkl: adapter('simkl') }, plan.unread),
      plan.writeTargets,
      plan.variables,
    );

    expect(sent).toEqual(['simkl']);
    expect(report.outcomes.find((outcome) => outcome.provider === 'trakt')).toMatchObject({
      status: 'error',
      transient: 'network',
    });
  });

  test('a replay with a read unanswered holds a mapping-skipped target too', async () => {
    const { setProviderSession } = await import('@/state/session/tokens');
    setProviderSession('anilist', { accessToken: 'tok' });
    episodeMap = null;
    httpHandler = async () => {
      throw new TypeError('Network request failed');
    };

    const plan = await planLogWrite(
      client(),
      {
        item: animeSeries(),
        entryEpisodes: [3],
        providers: ['trakt', 'anilist'],
        retryOf: { rewatch: false, unsent: ['trakt', 'anilist'] },
        replay: 'r1',
      },
      ['trakt', 'anilist'],
    );

    expect([...plan.mappingSkips.keys()]).toEqual(['trakt']);
    expect([...plan.unread.keys()].sort()).toEqual(['anilist', 'trakt']);
  });
});

async function connectHardcover(onMutation: (variables: Record<string, unknown>) => Response) {
  const { setProviderSession } = await import('@/state/session/tokens');
  setProviderSession('hardcover', { accessToken: 'tok' });
  const library: { entry: unknown } = { entry: null };
  httpHandler = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    if (body.query.startsWith('query BookEntry')) {
      return Response.json({
        data: { me: [{ user_books: library.entry == null ? [] : [library.entry] }] },
      });
    }
    if (!body.query.trimStart().startsWith('mutation'))
      return Response.json({ data: { books_by_pk: null } });
    return onMutation(body.variables);
  };
  return library;
}

describe('the Hardcover leg of the log fan-out (plan 0117 B3)', () => {
  const book: NormalizedMediaItem = {
    id: 'hardcover-427578',
    title: 'No Longer Human',
    coverImage: '',
    type: 'BOOK',
    currentProgress: 0,
    progressUnit: 'page',
    lastUpdated: '',
    externalIds: { hardcover: 427578 },
  };
  const everyProvider: ProviderId[] = [
    'trakt',
    'anilist',
    'letterboxd',
    'serializd',
    'simkl',
    'hardcover',
  ];

  test('a book finished late in the evening goes to Hardcover alone, on the reader’s day', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/Argentina/Buenos_Aires';
    const sent: Record<string, unknown>[] = [];
    await connectHardcover((variables) => {
      sent.push(variables);
      return Response.json({ data: { insert_user_book: { id: 900 } } });
    });
    const queryClient = client();

    // 22:30 on 31 October in Buenos Aires is already 1 November in UTC.
    let plan, report;
    try {
      plan = await planLogWrite(
        queryClient,
        { item: book, reading: { finished: true }, watchedAt: '2026-11-01T01:30:00.000Z' },
        everyProvider,
      );
      report = await fanOutLog(logAdapters(queryClient), plan.writeTargets, plan.variables);
    } finally {
      if (zone == null) delete process.env.TZ;
      else process.env.TZ = zone;
    }

    expect(plan.targets).toEqual(['hardcover']);
    expect(report.succeeded).toEqual(['hardcover']);
    expect(sent).toEqual([
      {
        object: {
          book_id: 427578,
          status_id: 3,
          user_date: '2026-10-31',
          action_at: '2026-11-01T01:30:00.000Z',
        },
      },
    ]);
  });

  test('a finish that landed but reported failure is not sent again, and the next log is a reread', async () => {
    let mutations = 0;
    const library = await connectHardcover(() => {
      mutations += 1;
      library.entry = {
        id: 456,
        status_id: 3,
        user_book_reads: [{ id: 12, finished_at: '2026-11-12' }],
      };
      return new Response('', { status: 504 });
    });
    const queryClient = client();

    const first = await planLogWrite(queryClient, { item: book, reading: { finished: true } }, [
      'hardcover',
    ]);
    const report = await fanOutLog(logAdapters(queryClient), first.writeTargets, first.variables);
    invalidateAfterLog(queryClient, first.item, report.succeeded, first.skipped);
    const retry = await planLogWrite(
      queryClient,
      {
        item: book,
        reading: { finished: true },
        providers: report.failed,
        retryOf: { rewatch: first.rewatch },
      },
      ['hardcover'],
    );
    const later = await planLogWrite(client(), { item: book, reading: { finished: true } }, [
      'hardcover',
    ]);

    expect(report.failed).toEqual(['hardcover']);
    expect(retry.skipped).toEqual(['hardcover']);
    expect(mutations).toBe(1);
    expect(later.variables.rewatch).toBe(true);
  });

  test('a retried log that got no answer is not sent again where no read can prove it did not land', async () => {
    await connectHardcover(() => Response.json({}));

    const retry = await planLogWrite(
      client(),
      {
        item: book,
        reading: { finished: false, page: 40 },
        providers: ['hardcover'],
        retryOf: { rewatch: false, unanswered: ['hardcover'] },
      },
      ['hardcover'],
    );

    expect(retry.unconfirmed).toEqual(['hardcover']);
  });
});
