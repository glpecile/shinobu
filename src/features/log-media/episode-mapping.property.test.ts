import { QueryClient } from '@tanstack/react-query';
import { describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as fc from 'fast-check';

import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import {
  buildAniZipEpisodeMap,
  episodeForAniDbNumber,
  type AniZipEpisodes,
} from '@/lib/providers/mapping/anizip';
import { placeInLayout } from '@/lib/providers/mapping/season-layout';

import {
  simklCombinedRelease,
  simklNumbersFromOne,
  simklNumbersMatchSchedule,
  type SimklEpisodeRow,
} from '@/lib/providers/simkl/reads';
import fixture from './hard-franchises.fixture.json';

globalThis.fetch = (async () => {
  throw new Error('network blocked');
}) as unknown as typeof fetch;

type Place = { season: number; number: number };
interface Cour extends AniListEpisodeSchedule {
  anilist: number;
  tvdb?: number;
  mal?: number;
  simkl?: number;
  zipIds?: import('@/lib/providers/mapping/anizip').AniZipIds | null;
  simklIds?: import('@/types/media').NormalizedMediaItem['externalIds'];
  simklEpisodes?: readonly SimklEpisodeRow[];
  soleMinutes?: number;
  episodes: number | null;
  prequel: { id: number; episodes: number } | 'none' | null;
  later: number[];
  zipEpisodes: AniZipEpisodes;
}
interface Franchise {
  name: string;
  tmdb: number;
  layout: { season: number; episodeCount: number }[];
  cours: Cour[];
}
const franchises: Franchise[] = fixture.franchises.map((franchise) => ({
  ...franchise,
  cours: franchise.cours.map((cour) => ({
    ...cour,
    prequel: typeof cour.prequel === 'string' ? 'none' : cour.prequel,
  })),
}));
let world = franchises[0];
const courOf = (anilistId: number) => world.cours.find((c) => c.anilist === anilistId);
const nothing = () => Effect.succeed(null);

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
mock.module('@/lib/core/mapping', () => ({
  cachedAniZipIds: (_c: unknown, { anilistId }: { anilistId: number }) => {
    const c = courOf(anilistId);
    return Effect.succeed(
      c
        ? c.zipIds !== undefined
          ? c.zipIds
          : { anilist: c.anilist, tvdb: c.tvdb, tmdb: world.tmdb, mal: c.mal }
        : null,
    );
  },
  cachedAniZipEpisodeMap: (_c: unknown, anilistId: number) => {
    const c = courOf(anilistId);
    return c == null
      ? Effect.succeed(null)
      : Effect.promise(() => buildAniZipEpisodeMap(c.zipEpisodes, async () => c));
  },
  cachedSeasonLayout: () => Effect.succeed(world.layout),
  cachedSimklNumbersMatchAniList: (_c: unknown, anilistId: number, numbers: readonly number[]) => {
    const c = courOf(anilistId);
    if (c?.simklIds?.anilist !== anilistId) return Effect.succeed(false);
    const rows = c.simklEpisodes ?? [];
    const lastEpisode = simklCombinedRelease(rows, c, c.soleMinutes ?? null);
    return Effect.succeed(
      lastEpisode != null ? { lastEpisode } : simklNumbersMatchSchedule(rows, c, numbers),
    );
  },
  cachedAniListPrequel: (_c: unknown, anilistId: number) =>
    Effect.succeed(courOf(anilistId)?.prequel ?? null),
  cachedAniListLaterCours: (_c: unknown, anilistId: number) =>
    Effect.succeed(courOf(anilistId)?.later ?? []),
  cachedAiredPlacement: () => Effect.succeed(null),
  cachedTmdbTvIdByTvdb: () => Effect.succeed(world.tmdb),
  cachedAniListFilmId: nothing,
  cachedAniListIdByTitle: nothing,
  cachedTraktLookup: nothing,
  cachedTraktTextSearch: nothing,
  cachedTmdbMovieIdByTitle: nothing,
  cachedSimklAnimeIds: (_c: unknown, { anilist }: { anilist: number }) =>
    Effect.succeed(courOf(anilist)?.simklIds ?? null),
  cachedTmdbAnimeMatch: nothing,
}));

const { planLog } = await import('@/lib/core/log/plan');
const { simklLogAdapter, withSimklEntryEpisodes } = await import('@/lib/core/log/adapters');
const { appEnv, runCore } = await import('@/state/env');
const { anilistQueryKeys } = await import('@/state/queries/anilist');

type Variables = Parameters<typeof planLog>[1];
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

async function plan(
  franchise: Franchise,
  variables: Variables,
  connected: readonly ('anilist' | 'serializd' | 'simkl')[] = CONNECTED,
) {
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
  return runCore(planLog(appEnv(queryClient), variables, [...connected]));
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
const dayAt = (n: number) => Date.UTC(2024, 0, 1 + n * 7);
const airDate = (n: number) => new Date(dayAt(n)).toISOString().slice(0, 10);

const franchiseArb = fc
  .record({
    lengths: fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 4 }),
    filing: fc.constantFrom('per-cour' as const, 'one-season' as const),
    extra: fc.integer({ min: 0, max: 12 }),
    specialCour: fc.option(fc.nat(3)),
  })
  .map(({ lengths, filing, extra, specialCour }) => {
    const offsets = lengths.map((_, i) => lengths.slice(0, i).reduce((sum, n) => sum + n, 0));
    const total = offsets.at(-1)! + lengths.at(-1)!;
    const hasSpecialAt = (i: number) => specialCour != null && specialCour % lengths.length === i;
    const franchise: Franchise = {
      name: 'Generated',
      tmdb: 7000,
      layout: [
        { season: 0, episodeCount: 3 },
        ...(filing === 'per-cour'
          ? lengths.map((n, i) => ({ season: i + 1, episodeCount: n }))
          : [{ season: 1, episodeCount: total + extra }]),
      ],
      cours: lengths.map((length, i) => {
        const hasSpecial = hasSpecialAt(i);
        const episodeCount = length + Number(hasSpecial);
        return {
          anilist: 1000 + i,
          tvdb: 9000,
          mal: 5000 + i,
          episodes: episodeCount,
          airing: range(1, episodeCount).map((episode) => ({
            episode,
            airingAt: dayAt(episode - Number(hasSpecial)) / 1000,
          })),
          prequel:
            i === 0
              ? 'none'
              : { id: 999 + i, episodes: lengths[i - 1] + Number(hasSpecialAt(i - 1)) },
          later: i + 1 < lengths.length ? [1001 + i] : [],
          zipEpisodes: {
            ...Object.fromEntries(
              range(1, length).map((n) => [
                n,
                {
                  seasonNumber: i + 1,
                  episodeNumber: n,
                  absoluteEpisodeNumber: offsets[i] + n,
                  airDate: airDate(n),
                },
              ]),
            ),
            ...(hasSpecial
              ? { S1: { seasonNumber: 0, episodeNumber: 1, airDate: airDate(0) } }
              : {}),
          },
        };
      }),
    };
    return { franchise, filing, offsets };
  });

const runArb = franchiseArb.chain((f) =>
  fc.nat(f.franchise.cours.length - 1).chain((i) => {
    const c = f.franchise.cours[i];
    const offset = Number(c.zipEpisodes.S1 != null);
    const episode = fc.integer({ min: 1 + offset, max: c.episodes! });
    return fc.tuple(episode, episode).map(([x, y]) => ({
      ...f,
      i,
      offset,
      a: Math.min(x, y),
      b: Math.max(x, y),
    }));
  }),
);
type Run = typeof runArb extends fc.Arbitrary<infer T> ? T : never;

const courIn = (run: Run) => run.franchise.cours[run.i];
const place = ({ filing, offsets, i, offset }: Run, n: number): Place =>
  filing === 'per-cour'
    ? { season: i + 1, number: n - offset }
    : { season: 1, number: offsets[i] + n - offset };
const places = (run: Run) => range(run.a, run.b).map((n) => place(run, n));

const check = (law: (run: Run) => Promise<void>) =>
  fc.assert(fc.asyncProperty(runArb, law), { numRuns: 100, seed: 1 });

describe('M1: a cour page logs its own entry numbers and the TMDB places', () => {
  test('entry numbers stay, episodes are the filing places', () =>
    check(async (run) => {
      const { variables: out } = await plan(run.franchise, {
        item: animeItem(courIn(run)),
        entryEpisodes: range(run.a, run.b),
      });
      expect(out.item.externalIds.anilist).toBe(courIn(run).anilist);
      expect(out.entryEpisodes).toEqual(range(run.a, run.b));
      expect(out.episodes).toEqual(places(run));
      if (run.offset === 1) {
        const special = await plan(run.franchise, {
          item: animeItem(courIn(run)),
          entryEpisodes: [1],
        });
        expect(special.variables.entryEpisodes).toEqual([1]);
        expect(special.variables.episodes).toBeUndefined();
        expect(special.mappingSkips.has('serializd')).toBe(true);
      }
    }));
});

describe('M2: an episode page reaches the cour that owns the episodes', () => {
  test('canonical places map back to entry numbers of cour i', () =>
    check(async (run) => {
      const { variables: out } = await plan(run.franchise, {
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
      const { variables: out } = await plan(run.franchise, {
        item: tvItem(run.franchise),
        episodes: places(run),
      });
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

describe('R1-R3: a real entry maps to a TMDB place, and both pages map it back', () => {
  const entries = franchises.flatMap((franchise) =>
    franchise.cours
      .filter((cour) => Object.keys(cour.zipEpisodes).length > 0)
      .map((cour) => ({
        name: franchise.name,
        anilist: cour.anilist,
        franchise,
        cour,
      })),
  );
  test('every fixture cour episode round-trips through its TMDB place', async () => {
    for (const { franchise, cour } of entries) {
      const offset = cour.anilist === 146065 ? 1 : 0;
      for (const n of range(1, cour.episodes!)) {
        const { variables: out, mappingSkips } = await plan(franchise, {
          item: animeItem(cour),
          entryEpisodes: [n],
        });
        const at = `${cour.anilist} e${n}`;
        expect([at, out.item.externalIds.anilist, out.entryEpisodes]).toEqual([
          at,
          cour.anilist,
          [n],
        ]);
        if (n <= offset) {
          expect([at, out.episodes, mappingSkips.has('serializd')]).toEqual([at, undefined, true]);
          continue;
        }
        expect([at, out.episodes?.length]).toEqual([at, 1]);
        const [p] = out.episodes!;
        expect([at, inLayout(franchise, p)]).toEqual([at, true]);
        const row = cour.zipEpisodes[n - offset]!;
        const placed = placeInLayout(franchise.layout, {
          season: row.seasonNumber!,
          number: row.episodeNumber!,
          ...(row.absoluteEpisodeNumber != null ? { absolute: row.absoluteEpisodeNumber } : {}),
        });
        expect([at, p]).toEqual([at, placed!]);
        for (const item of [animeItem(cour), tvItem(franchise)]) {
          const { variables: back } = await plan(franchise, { item, episodes: [p] });
          const via = `${at} via ${item.type} ${p.season}x${p.number}`;
          expect([via, back.item.externalIds.anilist, back.entryEpisodes]).toEqual([
            via,
            cour.anilist,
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
    ['Mushoku Tensei', 146065, 5, { season: 2, number: 4 }],
    ['Mushoku Tensei', 146065, 6, { season: 2, number: 5 }],
    ['Mushoku Tensei', 146065, 13, { season: 2, number: 12 }],
    ['Mushoku Tensei', 166873, 1, { season: 2, number: 13 }],
  ];
  test('pinned entries map to their TMDB place and back from both pages', async () => {
    for (const [name, anilist, n, at] of pins) {
      const franchise = franchises.find((f) => f.name.startsWith(name))!;
      const c = franchise.cours.find((x) => x.anilist === anilist)!;
      const label = `${anilist} e${n}`;
      const { variables: out } = await plan(franchise, { item: animeItem(c), entryEpisodes: [n] });
      expect([label, out.episodes]).toEqual([label, [at]]);
      for (const item of [animeItem(c), tvItem(franchise)]) {
        const { variables: back } = await plan(franchise, { item, episodes: [at] });
        expect([label, item.type, back.item.externalIds.anilist, back.entryEpisodes]).toEqual([
          label,
          item.type,
          anilist,
          [n],
        ]);
      }
    }
  });

  const mushoku = franchises.find((f) => f.cours.some((c) => c.anilist === 146065))!;
  const partOne = mushoku.cours.find((c) => c.anilist === 146065)!;

  test('an unverifiable mapping skips the target instead of guessing a number', async () => {
    const special = await plan(mushoku, { item: animeItem(partOne), entryEpisodes: [1] });
    expect(special.variables.episodes).toBeUndefined();
    expect(special.mappingSkips.has('serializd')).toBe(true);
    for (const item of [animeItem(partOne), tvItem(mushoku)]) {
      const back = await plan(mushoku, { item, episodes: [{ season: 0, number: 2 }] });
      expect(back.variables.entryEpisodes).toBeUndefined();
      expect(back.mappingSkips.has('anilist')).toBe(true);
    }

    const { S1: _special, ...shortTable } = partOne.zipEpisodes;
    const short = { ...partOne, zipEpisodes: shortTable };
    const empty = { ...mushoku.cours[0], zipEpisodes: {} };
    for (const [replaced, cour, n] of [
      [partOne, short, 13],
      [mushoku.cours[0], empty, 1],
    ] as const) {
      const franchise = {
        ...mushoku,
        cours: mushoku.cours.map((c) => (c === replaced ? cour : c)),
      };
      const out = await plan(franchise, { item: animeItem(cour), entryEpisodes: [n] });
      expect([cour.anilist, n, out.variables.episodes]).toEqual([cour.anilist, n, undefined]);
      expect([cour.anilist, n, out.mappingSkips.has('serializd')]).toEqual([cour.anilist, n, true]);
    }

    const unscheduled = { ...partOne, airing: [], prequel: 'none' as const };
    const franchise = {
      ...mushoku,
      layout: [{ season: 1, episodeCount: 12 }],
      cours: [unscheduled],
    };
    const forward = await plan(franchise, { item: animeItem(unscheduled), entryEpisodes: [2] });
    expect(forward.variables.episodes).toBeUndefined();
    expect(forward.mappingSkips.has('serializd')).toBe(true);
    const back = await plan(franchise, {
      item: tvItem(franchise),
      episodes: [{ season: 1, number: 2 }],
    });
    expect(back.variables.entryEpisodes).toBeUndefined();
    expect(back.mappingSkips.has('anilist')).toBe(true);
  });

  test('Mushoku Tensei 146065 keeps AniDB numbering for Simkl writes', async () => {
    const connected = ['anilist', 'serializd', 'simkl'] as const;
    const reverse = await plan(
      mushoku,
      { item: tvItem(mushoku), episodes: [{ season: 2, number: 4 }] },
      connected,
    );
    expect(reverse.variables.entryEpisodes).toEqual([5]);
    expect(reverse.simklEntryEpisodes).toEqual([4]);

    const sent: Array<{ entryEpisodes?: number[]; episodeMap?: unknown }> = [];
    const client = new QueryClient();
    const adapters = withSimklEntryEpisodes(
      {
        simkl: simklLogAdapter(appEnv(client), async (entry) => {
          sent.push(entry);
          return { status: 'ok' };
        }),
      },
      reverse.simklEntryEpisodes,
    );
    await adapters.simkl!(reverse.variables);
    expect(sent[0]?.entryEpisodes).toEqual([4]);

    const forward = await plan(
      mushoku,
      { item: animeItem(partOne), entryEpisodes: [5] },
      connected,
    );
    expect(forward.variables.entryEpisodes).toEqual([5]);
    expect(forward.simklEntryEpisodes).toEqual([4]);

    const special = await plan(
      mushoku,
      { item: animeItem(partOne), entryEpisodes: [1] },
      connected,
    );
    expect(special.mappingSkips.has('simkl')).toBe(true);

    const canonicalOnly = simklLogAdapter(appEnv(client), async (entry) => {
      sent.push(entry);
      return { status: 'ok' };
    });
    await canonicalOnly({ item: animeItem(partOne), episodes: [{ season: 2, number: 4 }] });
    const simklMap = sent[1]?.episodeMap as ReadonlyMap<number, { season: number; number: number }>;
    expect(simklMap.get(4)).toMatchObject({ season: 2, number: 4 });

    const tableless = { ...partOne, zipEpisodes: {} };
    const fresh = await plan(
      { ...mushoku, cours: [tableless] },
      { item: animeItem(tableless), entryEpisodes: [11] },
      ['anilist', 'simkl'],
    );
    expect(fresh.mappingSkips.has('simkl')).toBe(true);

    const publicAligned = {
      ...tableless,
      simklEpisodes: [
        {
          type: 'episode',
          episode: 1,
          date: new Date(partOne.airing[0].airingAt * 1000).toISOString(),
        },
      ],
    };
    const aligned = await plan(
      { ...mushoku, cours: [publicAligned] },
      { item: animeItem(publicAligned), entryEpisodes: [11] },
      ['anilist', 'simkl'],
    );
    expect(aligned.mappingSkips.has('simkl')).toBe(false);
    expect(aligned.variables.entryEpisodes).toEqual([11]);
    expect(aligned.simklEntryEpisodes).toBeUndefined();
  });

  test('Simkl-origin anime requests preserve AniDB numbering and remap AniList and canonical', async () => {
    const connected = ['anilist', 'serializd', 'simkl'] as const;
    const simklItem: Item = {
      ...animeItem(partOne),
      id: 'simkl-999',
      externalIds: {
        simkl: 999,
        anilist: partOne.anilist,
        mal: partOne.mal,
        tmdb: mushoku.tmdb,
        tvdb: partOne.tvdb,
      },
    };
    const simklRequest = {
      item: simklItem,
      entryEpisodes: [4],
      entryEpisodeSource: 'simkl' as const,
    };
    const out = await plan(mushoku, simklRequest, connected);
    expect(out.variables.episodes).toEqual([{ season: 2, number: 4 }]);
    expect(out.variables.entryEpisodes).toEqual([5]);
    expect(out.simklEntryEpisodes).toEqual([4]);
    expect(out.mappingSkips.size).toBe(0);

    const epOne = await plan(mushoku, { ...simklRequest, entryEpisodes: [1] }, [
      'simkl',
      'serializd',
    ]);
    expect(epOne.variables.episodes).toEqual([{ season: 2, number: 1 }]);
    expect(epOne.simklEntryEpisodes).toEqual([1]);

    const anilistRequest = { item: simklItem, entryEpisodes: [5] };
    const fromList = await plan(mushoku, anilistRequest, connected);
    expect(fromList.variables.entryEpisodes).toEqual([5]);
    expect(fromList.variables.episodes).toEqual([{ season: 2, number: 4 }]);
    expect(fromList.simklEntryEpisodes).toEqual([4]);

    for (const request of [simklRequest, anilistRequest]) {
      const withoutCanonicalTargets = await plan(mushoku, request, ['anilist', 'simkl']);
      expect(withoutCanonicalTargets.variables.entryEpisodes).toEqual([5]);
      expect(withoutCanonicalTargets.simklEntryEpisodes).toEqual([4]);
    }

    const legacy = await plan(mushoku, { ...anilistRequest, replay: 'saved-before-entry-source' }, [
      'anilist',
      'simkl',
    ]);
    expect([...legacy.mappingSkips.keys()]).toEqual(['anilist', 'simkl']);

    const unscheduled = { ...partOne, airing: [], prequel: 'none' as const };
    const unverifiedFranchise = {
      ...mushoku,
      layout: [{ season: 2, episodeCount: 12 }],
      cours: [unscheduled],
    };
    const anilistUnverified = await plan(
      unverifiedFranchise,
      { item: animeItem(unscheduled), entryEpisodes: [2] },
      connected,
    );
    expect(anilistUnverified.mappingSkips.has('serializd')).toBe(true);
    expect(anilistUnverified.mappingSkips.has('simkl')).toBe(true);

    const simklUnverified = await plan(unverifiedFranchise, simklRequest, connected);
    expect(simklUnverified.mappingSkips.has('serializd')).toBe(true);
    expect(simklUnverified.mappingSkips.has('anilist')).toBe(true);
    expect(simklUnverified.mappingSkips.has('simkl')).toBe(false);
    expect(simklUnverified.simklEntryEpisodes).toEqual([4]);
  });

  test('a Simkl item that links another show logs to the show of its ani.zip table', async () => {
    for (const externalIds of [
      { simkl: 999, anilist: partOne.anilist, tmdb: 292554, tvdb: 464142 },
      { simkl: 999, anilist: partOne.anilist, tmdb: 292554 },
      { simkl: 999, anilist: partOne.anilist, tmdb: 292554, tvdb: partOne.tvdb! },
    ]) {
      const { variables: out } = await plan(
        mushoku,
        {
          item: { ...animeItem(partOne), id: 'simkl-999', externalIds },
          entryEpisodes: [4],
          entryEpisodeSource: 'simkl',
        },
        ['anilist', 'serializd', 'simkl'],
      );
      expect(out.item.externalIds).toMatchObject({
        simkl: 999,
        tmdb: mushoku.tmdb,
        tvdb: partOne.tvdb!,
      });
      expect(out.episodes).toEqual([{ season: 2, number: 4 }]);
    }
  });

  test('Simkl diary episode numbers use the AniDB rows before TMDB placement', async () => {
    const map = await buildAniZipEpisodeMap(partOne.zipEpisodes, async () => partOne);
    if (map == null || map === 'unverified') throw new Error('Expected a verified episode map');
    for (const number of [1, 4]) {
      const row = episodeForAniDbNumber(map, number);
      expect(row).toBeDefined();
      expect(placeInLayout(mushoku.layout, row!)).toEqual({ season: 2, number });
    }
  });

  test('canonical season-one episodes on a shifted map still keep AniDB numbering for Simkl', async () => {
    const cour: Cour = {
      anilist: 9001,
      tvdb: 9001,
      mal: 9001,
      episodes: 3,
      airing: [1, 2, 3].map((episode) => ({ episode, airingAt: dayAt(episode - 1) / 1000 })),
      prequel: 'none',
      later: [],
      zipEpisodes: {
        S1: { seasonNumber: 0, episodeNumber: 1, airDate: airDate(0) },
        '1': { seasonNumber: 1, episodeNumber: 2, absoluteEpisodeNumber: 2, airDate: airDate(1) },
        '2': { seasonNumber: 1, episodeNumber: 3, absoluteEpisodeNumber: 3, airDate: airDate(2) },
      },
    };
    const franchise: Franchise = {
      name: 'SeasonOneSpecial',
      tmdb: 9001,
      layout: [{ season: 1, episodeCount: 3 }],
      cours: [cour],
    };
    const tv = tvItem(franchise);
    for (const item of [
      animeItem(cour),
      { ...tv, externalIds: { ...tv.externalIds, simkl: 42 } },
    ]) {
      const out = await plan(franchise, { item, episodes: [{ season: 1, number: 2 }] }, [
        'anilist',
        'serializd',
        'simkl',
      ]);
      expect(out.variables.entryEpisodes).toEqual([2]);
      expect(out.simklEntryEpisodes).toEqual([1]);
      // Simkl writes `anime[]` with the AniDB number only for an ANIME item.
      expect(out.variables.item.type).toBe('ANIME');
      expect(out.variables.item.externalIds.simkl).toBeUndefined();
      expect(out.variables.item.externalIds.mal).toBe(cour.mal);
    }
  });
});

describe('R5: airing entries without ani.zip episode rows', () => {
  for (const [id, number, expectedPlace] of [
    [213805, 11, { season: 1, number: 25 }],
    [203275, 7, { season: 1, number: 7 }],
  ] as const) {
    test(`${id} episode ${number} reaches Simkl and Serializd from both entry sources`, async () => {
      const franchise = franchises.find((f) => f.cours.some((c) => c.anilist === id))!;
      const cour = franchise.cours.find((c) => c.anilist === id)!;
      expect(cour.zipEpisodes).toEqual({});
      expect(cour.simklEpisodes?.filter((row) => row.type !== 'episode')).toEqual([]);
      expect(simklNumbersFromOne(cour.simklEpisodes ?? [])).toBe(true);
      for (const origin of ['anilist', 'simkl'] as const) {
        const item =
          origin === 'anilist'
            ? animeItem(cour)
            : {
                ...animeItem(cour),
                id: `simkl-${cour.simkl}`,
                externalIds: cour.simklIds!,
              };
        const result = await plan(
          franchise,
          {
            item,
            entryEpisodes: [number],
            ...(origin === 'simkl' ? { entryEpisodeSource: 'simkl' as const } : {}),
          },
          ['anilist', 'simkl', 'serializd'],
        );
        expect([...result.mappingSkips]).toEqual([]);
        expect(result.targets).toEqual(['anilist', 'simkl', 'serializd']);
        expect(result.variables.entryEpisodes).toEqual([number]);
        expect(result.simklEntryEpisodes ?? result.variables.entryEpisodes).toEqual([number]);
        expect(result.variables.episodes).toEqual([expectedPlace]);
      }
    });
  }

  test('146065 public specials block a tableless fallback and its table remaps regular episodes', async () => {
    const franchise = franchises.find((f) => f.cours.some((c) => c.anilist === 146065))!;
    const cour = franchise.cours.find((c) => c.anilist === 146065)!;
    expect(cour.simklEpisodes?.some((row) => row.type === 'special')).toBe(true);
    expect(simklNumbersFromOne(cour.simklEpisodes ?? [])).toBe(false);
    const tableless = { ...cour, zipEpisodes: {} };
    const noTable = await plan(
      { ...franchise, cours: [tableless] },
      {
        item: animeItem(tableless),
        entryEpisodes: [1],
      },
      ['anilist', 'simkl'],
    );
    expect(noTable.mappingSkips.has('simkl')).toBe(true);
    for (const [n, expected] of [
      [1, undefined],
      [2, 1],
      [13, 12],
    ] as const) {
      const result = await plan(franchise, { item: animeItem(cour), entryEpisodes: [n] }, [
        'anilist',
        'simkl',
      ]);
      if (expected == null) expect(result.mappingSkips.has('simkl')).toBe(true);
      else {
        expect(result.mappingSkips.has('simkl')).toBe(false);
        expect(result.simklEntryEpisodes).toEqual([expected]);
      }
    }
  });
});

describe('R6: a release that Simkl lists as one episode', () => {
  test('195448 saves Simkl episode 1 with its last episode and says so before that', async () => {
    const cour: Cour = {
      anilist: 195448,
      mal: 61968,
      simkl: 2829492,
      simklIds: { simkl: 2829492, anilist: 195448, mal: 61968 },
      simklEpisodes: [{ type: 'episode', episode: 1, date: '2026-12-31T00:00:00+09:00' }],
      soleMinutes: 50,
      episodes: 2,
      duration: 24,
      airing: [
        { episode: 1, airingAt: 1798718400 },
        { episode: 2, airingAt: 1798720200 },
      ],
      prequel: null,
      later: [],
      zipEpisodes: {},
    };
    const franchise: Franchise = { name: 'Karen Ogre', tmdb: 46195, layout: [], cours: [cour] };
    const log = (entryEpisodes: number[]) =>
      plan(franchise, { item: animeItem(cour), entryEpisodes }, ['anilist', 'simkl']);

    for (const batch of [[2], [1, 2]]) {
      const out = await log(batch);
      expect([...out.mappingSkips]).toEqual([]);
      expect(out.variables.entryEpisodes).toEqual(batch);
      expect(out.simklEntryEpisodes).toEqual([1]);
    }
    const first = await log([1]);
    expect([...first.mappingSkips]).toEqual([
      ['simkl', 'Simkl has this release as one episode. Log episode 2 to save it there'],
    ]);
    expect(first.variables.entryEpisodes).toEqual([1]);
    expect(first.simklSavedWith).toBe(2);
    expect((await log([1, 2])).simklSavedWith).toBeUndefined();

    const layout = [{ season: 1, episodeCount: 2 }];
    for (const connected of [
      ['anilist', 'simkl', 'serializd'],
      ['simkl', 'serializd'],
    ] as const) {
      const fromSimkl = await plan(
        { ...franchise, layout, cours: [{ ...cour, prequel: 'none' }] },
        {
          item: { ...animeItem(cour), externalIds: { ...cour.simklIds!, tmdb: 46195 } },
          entryEpisodes: [1],
          entryEpisodeSource: 'simkl',
        },
        connected,
      );
      expect([...fromSimkl.mappingSkips]).toEqual([]);
      expect(fromSimkl.variables.entryEpisodes).toEqual([1, 2]);
      expect(fromSimkl.simklEntryEpisodes).toEqual([1]);
      expect(fromSimkl.variables.episodes).toEqual([
        { season: 1, number: 1 },
        { season: 1, number: 2 },
      ]);
    }
  });
});
