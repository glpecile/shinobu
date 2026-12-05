import { QueryClient } from '@tanstack/react-query';
import { describe, expect, mock, test } from 'bun:test';
import * as fc from 'fast-check';

import fixture from './hard-franchises.fixture.json';

globalThis.fetch = (async () => {
  throw new Error('network blocked');
}) as unknown as typeof fetch;

type Place = { season: number; number: number };
interface Cour {
  anilist: number;
  tvdb: number;
  mal: number;
  episodes: number;
  prequel: { id: number; episodes: number } | null;
  later: number[];
  map: (number | (Place & { absolute: number }))[][];
}
interface Franchise {
  name: string;
  tmdb: number;
  layout: { season: number; episodeCount: number }[];
  cours: Cour[];
}
const franchises: Franchise[] = fixture.franchises;
let world = franchises[0];
const courOf = (anilistId: number) => world.cours.find((c) => c.anilist === anilistId);
const nothing = () => Promise.resolve(null);

mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: () => undefined,
    set: () => {},
    remove: () => {},
    getAllKeys: () => [],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('react-native', () => ({
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
}));
mock.module('@/lib/http/client', () => ({
  httpFetch: async () => {
    throw new Error('network blocked');
  },
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));
mock.module('@/state/queries/mapping', () => ({
  cachedAniZipIds: (_c: unknown, { anilistId }: { anilistId: number }) => {
    const c = courOf(anilistId);
    return Promise.resolve(
      c ? { anilist: c.anilist, tvdb: c.tvdb, tmdb: world.tmdb, mal: c.mal } : null,
    );
  },
  cachedAniZipEpisodeMap: (_c: unknown, anilistId: number) => {
    const c = courOf(anilistId);
    return Promise.resolve(c ? new Map(c.map as [number, unknown][]) : null);
  },
  cachedSeasonLayout: () => Promise.resolve(world.layout),
  cachedAniListPrequel: (_c: unknown, anilistId: number) =>
    Promise.resolve(courOf(anilistId)?.prequel ?? null),
  cachedAniListLaterCours: (_c: unknown, anilistId: number) =>
    Promise.resolve(courOf(anilistId)?.later ?? []),
  cachedTmdbTvIdByTvdb: () => Promise.resolve(world.tmdb),
  cachedAniListFilmId: nothing,
  cachedAniListIdByTitle: nothing,
  cachedTraktLookup: nothing,
  cachedTraktTextSearch: nothing,
  cachedTmdbMovieIdByTitle: nothing,
  cachedSimklAnimeIds: nothing,
  cachedTmdbAnimeMatch: nothing,
}));

const { planLogWrite } = await import('./use-log-media');
const { anilistQueryKeys } = await import('@/state/queries/anilist');

type Variables = Parameters<typeof planLogWrite>[1];
type Item = Variables['item'];
const base = { coverImage: '', currentProgress: 0, progressUnit: 'episode', lastUpdated: '' };
const CONNECTED = ['anilist', 'serializd'] as const;

const animeItem = (c: Cour): Item =>
  ({
    ...base,
    id: `a${c.anilist}`,
    title: 'Anime',
    type: 'ANIME',
    totalEpisodes: c.episodes,
    externalIds: { anilist: c.anilist, mal: c.mal },
  }) as Item;
const tvItem = (franchise: Franchise): Item =>
  ({
    ...base,
    id: 't',
    title: 'Show',
    type: 'TV',
    externalIds: {
      tmdb: franchise.tmdb,
      tvdb: franchise.cours[0].tvdb,
      anilist: franchise.cours[0].anilist,
    },
  }) as Item;

async function plan(franchise: Franchise, variables: Variables) {
  world = franchise;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  for (const c of franchise.cours) {
    queryClient.setQueryData(anilistQueryKeys.entryState(c.anilist), {
      episodes: c.episodes,
      entry: { status: 'CURRENT', progress: 0 },
    });
  }
  return (await planLogWrite(queryClient, variables, [...CONNECTED])).variables;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);

const franchiseArb = fc
  .record({
    lengths: fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 4 }),
    filing: fc.constantFrom('per-cour' as const, 'one-season' as const),
    extra: fc.integer({ min: 0, max: 12 }),
  })
  .map(({ lengths, filing, extra }) => {
    const offsets = lengths.map((_, i) => lengths.slice(0, i).reduce((sum, n) => sum + n, 0));
    const total = offsets.at(-1)! + lengths.at(-1)!;
    const franchise: Franchise = {
      name: 'Generated',
      tmdb: 7000,
      layout: [
        { season: 0, episodeCount: 3 },
        ...(filing === 'per-cour'
          ? lengths.map((n, i) => ({ season: i + 1, episodeCount: n }))
          : [{ season: 1, episodeCount: total + extra }]),
      ],
      cours: lengths.map((length, i) => ({
        anilist: 1000 + i,
        tvdb: 9000,
        mal: 5000 + i,
        episodes: length,
        prequel: i === 0 ? null : { id: 999 + i, episodes: lengths[i - 1] },
        later: i + 1 < lengths.length ? [1001 + i] : [],
        map: range(1, length).map((n) => [
          n,
          { season: i + 1, number: n, absolute: offsets[i] + n },
        ]),
      })),
    };
    return { franchise, filing, offsets };
  });

const runArb = franchiseArb.chain((f) =>
  fc
    .nat(f.franchise.cours.length - 1)
    .chain((i) =>
      fc
        .tuple(
          fc.integer({ min: 1, max: f.franchise.cours[i].episodes }),
          fc.integer({ min: 1, max: f.franchise.cours[i].episodes }),
        )
        .map(([x, y]) => ({ ...f, i, a: Math.min(x, y), b: Math.max(x, y) })),
    ),
);
type Run = typeof runArb extends fc.Arbitrary<infer T> ? T : never;

const courIn = (run: Run) => run.franchise.cours[run.i];
const place = ({ filing, offsets, i }: Run, n: number): Place =>
  filing === 'per-cour' ? { season: i + 1, number: n } : { season: 1, number: offsets[i] + n };
const places = (run: Run) => range(run.a, run.b).map((n) => place(run, n));

const check = (law: (run: Run) => Promise<void>) =>
  fc.assert(fc.asyncProperty(runArb, law), { numRuns: 100 });

describe('M1: a cour page logs its own entry numbers and the TMDB places', () => {
  test('entry numbers stay, episodes are the filing places', () =>
    check(async (run) => {
      const out = await plan(run.franchise, {
        item: animeItem(courIn(run)),
        entryEpisodes: range(run.a, run.b),
      });
      expect(out.item.externalIds.anilist).toBe(courIn(run).anilist);
      expect(out.entryEpisodes).toEqual(range(run.a, run.b));
      expect(out.episodes).toEqual(places(run));
    }));
});

describe('M2: an episode page reaches the cour that owns the episodes', () => {
  test('canonical places map back to entry numbers of cour i', () =>
    check(async (run) => {
      const out = await plan(run.franchise, {
        item: animeItem(courIn(run)),
        episodes: places(run),
      });
      expect(out.item.externalIds.anilist).toBe(courIn(run).anilist);
      expect(out.entryEpisodes).toEqual(range(run.a, run.b));
    }));
});

describe('M3: the TMDB show page reaches the cour that owns the episodes', () => {
  test('a TV item filed against cour 0 is rerouted', () =>
    check(async (run) => {
      const out = await plan(run.franchise, { item: tvItem(run.franchise), episodes: places(run) });
      expect(out.item.externalIds.anilist).toBe(courIn(run).anilist);
      expect(out.entryEpisodes).toEqual(range(run.a, run.b));
    }));
});

describe('M4: AniList progress never exceeds the cour length', () => {
  test.todo(
    'a batch across two cours of a one-season TMDB show reaches AniList with entry numbers',
  );
});

const inLayout = (franchise: Franchise, p: Place) =>
  franchise.layout.some(
    (s) => s.season === p.season && s.season >= 1 && p.number >= 1 && p.number <= s.episodeCount,
  );

const entriesOf = (c: Cour) => c.map.map(([n]) => n as number);

describe('R1-R3: a real entry maps to a TMDB place, and both pages map it back', () => {
  test.each(franchises)('$name', async (franchise) => {
    for (const c of franchise.cours) {
      for (const n of entriesOf(c)) {
        const out = await plan(franchise, { item: animeItem(c), entryEpisodes: [n] });
        const at = `${c.anilist} e${n}`;
        expect([at, out.item.externalIds.anilist, out.entryEpisodes]).toEqual([at, c.anilist, [n]]);
        expect([at, out.episodes?.length]).toEqual([at, 1]);
        const [p] = out.episodes!;
        expect([at, inLayout(franchise, p)]).toEqual([at, true]);
        for (const item of [animeItem(c), tvItem(franchise)]) {
          const back = await plan(franchise, { item, episodes: [p] });
          const via = `${at} via ${item.type} ${p.season}x${p.number}`;
          expect([via, back.item.externalIds.anilist, back.entryEpisodes]).toEqual([
            via,
            c.anilist,
            [n],
          ]);
        }
      }
    }
  });
});

describe('R4: pinned real TMDB places', () => {
  const pins: [string, number, number, Place][] = [
    ['The Apothecary Diaries', 176301, 5, { season: 1, number: 29 }],
    ['The Apothecary Diaries', 161645, 24, { season: 1, number: 24 }],
    ['Frieren', 182255, 1, { season: 1, number: 29 }],
    ['Dan Da Dan', 185660, 3, { season: 1, number: 15 }],
    ['Cyberpunk: Edgerunners', 195539, 3, { season: 2, number: 3 }],
    ['Mushoku Tensei', 166873, 1, { season: 2, number: 13 }],
  ];
  test.each(pins)('%s %d e%d', async (name, anilist, n, at) => {
    const franchise = franchises.find((f) => f.name.startsWith(name))!;
    const c = franchise.cours.find((x) => x.anilist === anilist)!;
    const out = await plan(franchise, { item: animeItem(c), entryEpisodes: [n] });
    expect(out.episodes).toEqual([at]);
  });
});
