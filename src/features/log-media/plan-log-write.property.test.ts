import { QueryClient } from '@tanstack/react-query';
import { describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as fc from 'fast-check';

import type { LogMediaVariables } from '@/lib/core/log/fan-out';
import type { ProviderId } from '@/lib/providers/types';

type PlanArgs = [variables: LogMediaVariables, connected: readonly ProviderId[]];

const fetchCalls: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  fetchCalls.push(String(input));
  throw new Error('network blocked');
}) as unknown as typeof fetch;

const world = {
  has: {} as Record<string, boolean>,
  fail: new Set<string>(),
  keys: [] as string[],
  shape: 0,
  anilistMax: 1,
  episodic: false,
  traktId: 0 as number | undefined,
  mediaId: 0 as number | undefined,
};
const store = new Map<string, string>();
const nothing = () => Effect.succeed(null);

const anilistEntry = () => {
  const { has, shape, anilistMax, episodic } = world;
  if (has.anilist) {
    return [
      { status: 'COMPLETED', progress: episodic ? 0 : 12 },
      { status: 'REPEATING', progress: anilistMax },
      episodic
        ? { status: 'CURRENT', progress: anilistMax }
        : { status: 'COMPLETED', progress: anilistMax },
    ][shape % 3];
  }
  return [
    null,
    { status: 'PLANNING', progress: 0 },
    { status: 'CURRENT', progress: anilistMax - 1 },
  ][shape % 3];
};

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
  httpFetch: async () => {
    fetchCalls.push('http-transport');
    throw new Error('network blocked');
  },
}));
mock.module('@/lib/providers/serializd/transport', () => ({
  serializdBaseUrl: 'https://api.test',
  serializdFetch: async (input: unknown) => {
    if (world.fail.has('serializd')) throw new TypeError('Network request failed');
    if (!String(input).includes('/diary')) return new Response('', { status: 404 });
    const reviews = world.has.serializd
      ? [
          {
            showId: 20,
            episodeNumber: 1,
            seasonName: 'Season 1',
            dateAdded: '2999-01-01T00:00:02Z',
            backdate: '2999-01-01T00:00:01Z',
          },
        ]
      : [];
    return Response.json({ reviews, totalPages: 1 });
  },
}));
mock.module('@/lib/core/mapping', () => {
  const seasonOne = new Map(
    Array.from({ length: 12 }, (_, i) => [i + 1, { season: 1, number: i + 1, absolute: i + 1 }]),
  );
  return {
    cachedAniZipIds: nothing,
    cachedAniListFilmId: nothing,
    cachedAniListIdByTitle: nothing,
    cachedTraktLookup: nothing,
    cachedTraktTextSearch: nothing,
    cachedTmdbMovieIdByTitle: nothing,
    cachedAniZipEpisodeMap: () => Effect.succeed(seasonOne),
    cachedSeasonLayout: () => Effect.succeed([{ season: 1, episodeCount: 12 }]),
    cachedAniListPrequel: () => Effect.succeed('none'),
    cachedSimklAnimeIds: nothing,
    cachedSimklNumbersMatchAniList: () => Effect.succeed(false),
    cachedTmdbAnimeMatch: nothing,
    cachedAniListLaterCours: () => Effect.succeed([]),
    cachedAiredPlacement: () => Effect.succeed(null),
    cachedTmdbTvIdByTvdb: nothing,
  };
});

const { ProviderNetworkError } = await import('@/lib/providers/errors');
const down = (provider: string) =>
  Effect.fail(new ProviderNetworkError({ provider, cause: 'down' } as never));

const traktReads = await import('@/lib/providers/trakt/reads');
const anilistReads = await import('@/lib/providers/anilist/reads');
const hardcoverReads = await import('@/lib/providers/hardcover/reads');
const letterboxdWatched = await import('@/lib/providers/letterboxd/watched');
mock.module('@/lib/providers/trakt/reads', () => ({
  ...traktReads,
  getWatchedMovies: (deps: unknown) =>
    deps == null
      ? Effect.die('a Trakt read got no deps')
      : world.fail.has('trakt')
        ? down('trakt')
        : Effect.succeed(
            world.has.trakt ? [{ externalIds: { trakt: 1, tmdb: 2, imdb: 'tt1' } }] : [],
          ),
  getShowWatchedProgress: (deps: unknown, params: { traktId?: number }) =>
    deps == null || params?.traktId !== world.traktId
      ? Effect.die('a Trakt progress read got no deps or the wrong show')
      : world.fail.has('trakt')
        ? down('trakt')
        : Effect.succeed({ watchedKeys: new Set(world.has.trakt ? world.keys : []) }),
}));
mock.module('@/lib/providers/anilist/reads', () => ({
  ...anilistReads,
  getEntryState: (deps: unknown, params: { mediaId?: number }) =>
    deps == null || params?.mediaId !== world.mediaId
      ? Effect.die('an AniList read got no deps or the wrong media')
      : world.fail.has('anilist')
        ? down('anilist')
        : Effect.succeed({ total: 12, volumes: null, entry: anilistEntry() }),
}));
mock.module('@/lib/providers/hardcover/reads', () => ({
  ...hardcoverReads,
  getBookEntry: () =>
    world.fail.has('hardcover')
      ? down('hardcover')
      : Effect.succeed(
          world.has.hardcover ? { id: 1, statusId: 3, openRead: null, finishedOn: [] } : null,
        ),
}));
mock.module('@/lib/providers/letterboxd/watched', () => ({
  ...letterboxdWatched,
  getLetterboxdFilmWatch: (_deps: unknown, item: object) =>
    world.fail.has('letterboxd')
      ? down('letterboxd')
      : Effect.succeed(world.has.letterboxd ? { ...item, currentProgress: 1 } : null),
  resolveFilmSlug: () => Effect.succeed('film'),
}));

const { withMappingSkips, withUnconfirmed, withUnread } = await import('@/lib/core/log/adapters');
const { planLog } = await import('@/lib/core/log/plan');
const { appEnv, runCore } = await import('@/state/env');
const planLogWrite = (queryClient: QueryClient, ...rest: PlanArgs) =>
  runCore(planLog(appEnv(queryClient), ...rest));
const { fanOutLog } = await import('@/lib/core/log/fan-out');
const { setProviderSession } = await import('@/state/session/tokens');
setProviderSession('serializd', { accessToken: 'tok', username: 'glp' });
setProviderSession('letterboxd', { accessToken: '', username: 'member' });

type P = 'trakt' | 'anilist' | 'simkl' | 'serializd' | 'letterboxd' | 'hardcover';
const PROVIDERS: readonly P[] = [
  'trakt',
  'anilist',
  'simkl',
  'serializd',
  'letterboxd',
  'hardcover',
];
const SUPPORTS: Record<P, readonly string[]> = {
  trakt: ['TV', 'MOVIE'],
  anilist: ['ANIME', 'MANGA'],
  simkl: ['TV', 'MOVIE', 'ANIME'],
  serializd: ['TV'],
  letterboxd: ['MOVIE'],
  hardcover: ['BOOK'],
};
const PROVES_ABSENCE: readonly P[] = ['trakt', 'anilist', 'serializd'];

const base = {
  coverImage: '',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
} as const;
type Item = Parameters<typeof planLogWrite>[1]['item'];
interface ItemCase {
  item: Item;
  intent: {
    episodes?: { season: number; number: number }[];
    episode?: { season: number; number: number };
    entryEpisodes?: number[];
  };
}
const show = (id: string, externalIds: Record<string, unknown>): Item =>
  ({ ...base, id, title: 'Show', type: 'TV', externalIds }) as Item;
const movie = (id: string, externalIds: Record<string, unknown>): Item =>
  ({ ...base, id, title: 'Movie', type: 'MOVIE', externalIds }) as Item;
const anime = (id: string, externalIds: Record<string, unknown>, isFilm?: boolean): Item =>
  ({ ...base, id, title: 'Anime', type: 'ANIME', isFilm, externalIds }) as Item;
const ep11 = { season: 1, number: 1 };

const ITEMS = {
  movie: {
    item: movie('m', { trakt: 1, tmdb: 2, letterboxd: 'film' }),
    intent: {},
  },
  movieTraktOnly: { item: movie('m1', { trakt: 1 }), intent: {} },
  movieTmdbOnly: { item: movie('m2', { tmdb: 2 }), intent: {} },
  movieImdbOnly: { item: movie('m3', { imdb: 'tt1' }), intent: {} },
  movieOther: { item: movie('m4', { trakt: 7, tmdb: 8, imdb: 'tt9' }), intent: {} },
  tv: { item: show('t', { trakt: 10, tmdb: 20 }), intent: { episodes: [ep11] } },
  tvSingle: { item: show('t3', { trakt: 10, tmdb: 20 }), intent: { episode: ep11 } },
  tvEmptyBatch: {
    item: show('t4', { trakt: 10, tmdb: 20 }),
    intent: { episodes: [], episode: ep11 },
  },
  tvNoTrakt: { item: show('t1', { tmdb: 20 }), intent: { episodes: [ep11] } },
  tvNoTmdb: { item: show('t2', { trakt: 10 }), intent: { episodes: [ep11] } },
  animeFilm: { item: anime('af', { anilist: 31, trakt: 1, tmdb: 2 }, true), intent: {} },
  animeSeries: {
    item: anime('a', { anilist: 30, trakt: 10, tmdb: 20, tvdb: 5 }),
    intent: { entryEpisodes: [1] },
  },
  animeOnly: { item: anime('ao', { anilist: 32 }), intent: { entryEpisodes: [1, 2] } },
  animeNoAnilist: { item: anime('an', { trakt: 10, tmdb: 20 }), intent: { episodes: [ep11] } },
  manga: {
    item: {
      ...base,
      id: 'mg',
      title: 'Manga',
      type: 'MANGA',
      progressUnit: 'chapter',
      externalIds: { anilist: 40 },
    } as Item,
    intent: {},
  },
  bookVolume: {
    item: {
      ...base,
      id: 'bv',
      title: 'BookVol',
      type: 'BOOK',
      anilistVolume: 3,
      externalIds: { hardcover: 50, anilist: 41 },
    } as Item,
    intent: {},
  },
} satisfies Record<string, ItemCase>;
type ItemName = keyof typeof ITEMS;
const ITEM_NAMES = Object.keys(ITEMS) as ItemName[];

type Kind = 'first' | 'retry' | 'replay';
type Role = 'out' | 'unsent' | 'unanswered' | 'plain';
type Failures = 'none' | 'some' | 'free';
type Platform = 'ios' | 'web';

interface History {
  kind: Kind;
  item: ItemName;
  platform: Platform;
  connected: P[];
  has: Record<P, boolean>;
  fail: Record<P, boolean>;
  pick: number;
  shape: number;
  rewatch: boolean;
  roles: Record<P, Role>;
}
interface Plan {
  kind: Kind;
  item: ItemName;
  platform: Platform;
  routed: P[];
  has: Record<P, boolean>;
  failed: P[];
  selected: P[];
  shape: number;
  rewatch: boolean;
  roles: Record<P, Role>;
}

const perProvider = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<Record<P, T>> =>
  fc.record({
    trakt: arb,
    anilist: arb,
    simkl: arb,
    serializd: arb,
    letterboxd: arb,
    hardcover: arb,
  });

const historyArbitrary = (kinds: readonly Kind[]): fc.Arbitrary<History> =>
  fc.record({
    kind: fc.constantFrom(...kinds),
    item: fc.constantFrom(...ITEM_NAMES),
    platform: fc.constantFrom<Platform>('ios', 'web'),
    connected: fc.shuffledSubarray([...PROVIDERS]),
    has: perProvider(fc.boolean()),
    fail: perProvider(fc.boolean()),
    pick: fc.nat(5),
    shape: fc.nat(2),
    rewatch: fc.boolean(),
    roles: perProvider(fc.constantFrom<Role>('out', 'unsent', 'unanswered', 'plain')),
  });

const idsOf = (name: ItemName): Record<string, unknown> => ITEMS[name].item.externalIds;
const isFilm = (name: ItemName) =>
  (ITEMS[name].item as { isFilm?: boolean }).isFilm === true || ITEMS[name].item.type === 'MOVIE';

const typesOf = (name: ItemName): string[] => {
  const { item } = ITEMS[name];
  const ids = idsOf(name);
  if (item.type === 'ANIME') {
    const crossIds = ids.trakt != null || ids.tmdb != null || ids.tvdb != null;
    return ['ANIME', ...(crossIds ? [isFilm(name) ? 'MOVIE' : 'TV'] : [])];
  }
  if (item.type === 'BOOK' && ids.anilist != null) return ['BOOK', 'MANGA'];
  return [item.type];
};

const carries = (name: ItemName, tracker: P): boolean => {
  const { item } = ITEMS[name];
  const ids = idsOf(name);
  if (item.type === 'BOOK') {
    if (tracker === 'hardcover') return ids.hardcover != null;
    return tracker === 'anilist' && ids.anilist != null && item.anilistVolume != null;
  }
  if (item.type === 'MANGA') return tracker === 'anilist' && ids.anilist != null;
  return true;
};

const routedFor = (name: ItemName, connected: readonly P[], platform: Platform): P[] =>
  connected.filter(
    (tracker) =>
      SUPPORTS[tracker].some((type) => typesOf(name).includes(type)) &&
      carries(name, tracker) &&
      !(tracker === 'letterboxd' && platform === 'web'),
  );

const readOf = (name: ItemName, tracker: P): 'real' | 'absent' | 'unprovable' | 'unreadable' => {
  const { item, intent } = ITEMS[name] as ItemCase;
  const ids = idsOf(name);
  const batch = intent.episodes?.length ?? 0;
  const episodic = batch > 0 || intent.episode != null || intent.entryEpisodes != null;
  if (tracker === 'simkl') return 'unreadable';
  if (tracker === 'anilist' && item.type === 'BOOK') return 'unreadable';
  if (tracker === 'letterboxd' && (episodic || (ids.letterboxd == null && ids.tmdb == null)))
    return 'absent';
  if (tracker === 'serializd' && (ids.tmdb == null || !(episodic && (batch > 0 ? batch : 1) === 1)))
    return 'absent';
  if (tracker === 'hardcover' && ids.hardcover == null) return 'absent';
  if (tracker === 'anilist' && ids.anilist == null) return 'absent';
  if (tracker === 'trakt' && !isFilm(name) && ids.trakt == null) return 'unprovable';
  return 'real';
};

const WATCHED_FILM: Record<string, unknown> = { trakt: 1, tmdb: 2, imdb: 'tt1' };
const namesWatchedFilm = (name: ItemName) =>
  Object.entries(WATCHED_FILM).some(([key, id]) => idsOf(name)[key] === id);

const answerOf = (plan: Plan, tracker: P): boolean | null => {
  const read = readOf(plan.item, tracker);
  if (read === 'unreadable') return null;
  if (read === 'absent') return false;
  if (read === 'unprovable') return plan.kind === 'first' ? false : null;
  if (plan.failed.includes(tracker)) return null;
  if (tracker === 'trakt' && isFilm(plan.item))
    return plan.has.trakt && namesWatchedFilm(plan.item);
  return plan.has[tracker];
};

const model = (plan: Plan) => {
  const targets = plan.routed;
  const answers = targets.map((tracker) => ({ tracker, answer: answerOf(plan, tracker) }));
  const answering = answers.filter((a): a is { tracker: P; answer: boolean } => a.answer != null);
  const anyLacks = answering.some((a) => !a.answer);
  const firstSkipped = anyLacks ? answering.filter((a) => a.answer).map((a) => a.tracker) : [];

  const inRound = answers.filter((a) => plan.selected.includes(a.tracker));
  const retrySkipped: P[] = [];
  const retrySent: P[] = [];
  for (const { tracker, answer } of inRound) {
    if (plan.rewatch) retrySent.push(tracker);
    else if (answer === true) retrySkipped.push(tracker);
    else if (answer === false) {
      const mayHaveLanded = plan.roles[tracker] === 'unanswered';
      if (!mayHaveLanded || PROVES_ABSENCE.includes(tracker)) retrySent.push(tracker);
    } else if (plan.roles[tracker] === 'unsent') retrySent.push(tracker);
  }

  return {
    targets,
    first: {
      skipped: firstSkipped,
      writeTargets: targets.filter((tracker) => !firstSkipped.includes(tracker)),
      rewatch: answering.length > 0 && !anyLacks,
      answered: answering.length,
    },
    retry: { skipped: retrySkipped, sent: retrySent, rewatch: plan.rewatch },
    replayUnread: inRound
      .filter(({ tracker }) => readOf(plan.item, tracker) === 'real')
      .map((a) => a.tracker)
      .filter((tracker) => plan.failed.includes(tracker)),
  };
};

const resolver = (failures: Failures, h: History): Plan => {
  const routed = routedFor(h.item, h.connected, h.platform);
  const retried = h.kind !== 'first';
  let selected = retried ? routed.filter((tracker) => h.roles[tracker] !== 'out') : [];
  if (retried && selected.length === 0) selected = routed.slice(0, 1);
  const roles = { ...h.roles };
  for (const tracker of selected) if (roles[tracker] === 'out') roles[tracker] = 'plain';
  for (const tracker of PROVIDERS) if (!selected.includes(tracker)) roles[tracker] = 'out';
  const failed: P[] = failures === 'none' ? [] : PROVIDERS.filter((tracker) => h.fail[tracker]);
  if (failures === 'some') {
    const readable = (retried ? selected : routed).filter(
      (tracker) => readOf(h.item, tracker) === 'real',
    );
    const forced = readable[h.pick % Math.max(readable.length, 1)];
    if (forced != null && !failed.includes(forced)) failed.push(forced);
  }
  return {
    kind: h.kind,
    item: h.item,
    platform: h.platform,
    routed: retried ? selected : routed,
    has: h.has,
    failed,
    selected,
    shape: h.shape,
    rewatch: h.rewatch,
    roles,
  };
};

interface Seen {
  targets: P[];
  skipped: P[];
  writeTargets: P[];
  rewatch: boolean;
  unread: P[];
  sent: P[];
  outcomes: P[];
}

const drive = async (plan: Plan): Promise<Seen> => {
  process.env.EXPO_OS = plan.platform;
  world.has = { ...plan.has };
  world.fail = new Set(plan.failed);
  world.keys = ['1-1', '1-2', '1-3'];
  const { item, intent } = ITEMS[plan.item] as ItemCase;
  world.shape = plan.shape;
  world.traktId = item.externalIds.trakt;
  world.mediaId = item.externalIds.anilist;
  world.episodic = intent.entryEpisodes != null;
  world.anilistMax = Math.max(
    ...(intent.entryEpisodes ?? intent.episodes?.map((episode) => episode.number) ?? [1]),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  type Variables = Parameters<typeof planLogWrite>[1];
  const listed = (role: Role) => plan.selected.filter((tracker) => plan.roles[tracker] === role);
  const retryFields =
    plan.kind === 'first'
      ? {}
      : {
          providers: plan.selected,
          retryOf: {
            rewatch: plan.rewatch,
            unsent: listed('unsent'),
            unanswered: listed('unanswered'),
            firstSend: { at: 1, backdate: 1 },
          },
          ...(plan.kind === 'replay' ? { replay: 'r1' } : {}),
        };
  if (plan.kind !== 'first') {
    const real = { has: world.has, fail: world.fail };
    world.has = Object.fromEntries(PROVIDERS.map((tracker) => [tracker, !plan.has[tracker]]));
    world.fail = new Set();
    await planLogWrite(queryClient, { ...intent, item } as Variables, plan.routed).catch(
      () => undefined,
    );
    world.has = real.has;
    world.fail = real.fail;
  }
  const written = await planLogWrite(
    queryClient,
    { ...intent, item, ...retryFields } as Variables,
    plan.routed,
  );
  const sent: P[] = [];
  const recording = Object.fromEntries(
    PROVIDERS.map((tracker) => [
      tracker,
      async () => {
        sent.push(tracker);
        return { status: 'ok' as const };
      },
    ]),
  );
  const report = await fanOutLog(
    withUnread(
      withUnconfirmed(withMappingSkips(recording, written.mappingSkips), written.unconfirmed),
      written.unread,
    ),
    written.writeTargets,
    written.variables,
  );
  if (fetchCalls.length > 0) throw new Error(`a network call was attempted: ${fetchCalls[0]}`);
  return {
    targets: [...written.targets] as P[],
    skipped: [...written.skipped] as P[],
    writeTargets: [...written.writeTargets] as P[],
    rewatch: written.rewatch,
    unread: [...written.unread.keys()] as P[],
    sent,
    outcomes: report.outcomes.map((outcome) => outcome.provider as P),
  };
};

const sorted = <T extends string>(list: readonly T[]): T[] => [...list].sort();
const entriesOf = (seen: Seen) => sorted([...seen.skipped, ...seen.outcomes]);
const property = (
  kinds: readonly Kind[],
  failures: Failures,
  check: (seen: Seen, plan: Plan) => void,
) =>
  fc.assert(
    fc.asyncProperty(historyArbitrary(kinds), async (history) => {
      const plan = resolver(failures, history);
      check(await drive(plan), plan);
    }),
    { numRuns: 100, seed: 1 },
  );

const checkFirst = (seen: Seen, plan: Plan) => {
  const expected = model(plan).first;
  expect(sorted(seen.skipped)).toEqual(sorted(expected.skipped));
  expect(sorted(seen.writeTargets)).toEqual(sorted(expected.writeTargets));
  expect(seen.rewatch).toBe(expected.rewatch);
};

const checkAnswered = (seen: Seen, plan: Plan) => {
  if (model(plan).first.answered > 0) checkFirst(seen, plan);
};
const checkRetry = (seen: Seen, plan: Plan) => {
  const expected = model(plan).retry;
  expect(seen.rewatch).toBe(expected.rewatch);
  expect(sorted(seen.skipped)).toEqual(sorted(expected.skipped));
  expect(sorted(seen.sent)).toEqual(sorted(expected.sent));
};
const checkReplay = (seen: Seen, plan: Plan) => {
  const unread = model(plan).replayUnread;
  expect(sorted(seen.unread.filter((tracker) => unread.includes(tracker)))).toEqual(sorted(unread));
  expect(seen.sent.filter((tracker) => unread.includes(tracker))).toEqual([]);
};
const checkTargets = (seen: Seen, plan: Plan) => {
  const { targets } = model(plan);
  expect(sorted(seen.targets)).toEqual(sorted(targets));
  expect(entriesOf(seen)).toEqual(sorted(targets));
};

interface Scene {
  kind?: Kind;
  item: ItemName;
  connected: P[];
  platform?: Platform;
  has?: P[];
  fail?: P[];
  shape?: number;
  rewatch?: boolean;
  unsent?: P[];
  unanswered?: P[];
  plain?: P[];
}
const planOfScene = (s: Scene): Plan => {
  const kind = s.kind ?? 'first';
  const flag = (list: P[] | undefined) => (tracker: P) => list?.includes(tracker) ?? false;
  const roleOf = (tracker: P): Role =>
    flag(s.unsent)(tracker)
      ? 'unsent'
      : flag(s.unanswered)(tracker)
        ? 'unanswered'
        : flag(s.plain)(tracker)
          ? 'plain'
          : 'out';
  const roles = Object.fromEntries(PROVIDERS.map((t) => [t, roleOf(t)])) as Record<P, Role>;
  const selected = kind === 'first' ? [] : s.connected.filter((t) => roles[t] !== 'out');
  return {
    kind,
    item: s.item,
    platform: s.platform ?? 'ios',
    routed: kind === 'first' ? s.connected : selected,
    has: Object.fromEntries(PROVIDERS.map((t) => [t, flag(s.has)(t)])) as Record<P, boolean>,
    failed: s.fail ?? [],
    selected,
    shape: s.shape ?? 0,
    rewatch: s.rewatch ?? false,
    roles,
  };
};
const run = (s: Scene): Promise<Seen> => drive(planOfScene(s));

const FILM: P[] = ['trakt', 'anilist'];
const TV: P[] = ['trakt', 'serializd'];
const LIST: P[] = ['anilist', 'trakt', 'simkl'];
const TL: P[] = ['trakt', 'letterboxd'];

type Opts = Omit<Scene, 'item' | 'connected'>;
type FirstRow = [
  name: string,
  item: ItemName,
  connected: P[],
  opts: Opts,
  skipped: P[],
  rewatch: boolean,
  write: P[],
];
const checkFirstRows = async (rows: FirstRow[]) => {
  for (const [name, item, connected, opts, skipped, rewatch, write] of rows) {
    const seen = await run({ item, connected, ...opts });
    expect({
      name,
      skipped: sorted(seen.skipped),
      rewatch: seen.rewatch,
      write: sorted(seen.writeTargets),
    }).toEqual({ name, skipped: sorted(skipped), rewatch, write: sorted(write) });
  }
};

describe('A1: a tracker whose watch-state read fails has no say in first watch vs. rewatch and is still written (#369)', () => {
  test('property', () => property(['first'], 'some', checkFirst));

  test('a down tracker is still written beside the answering ones', () =>
    checkFirstRows([
      [
        'anilist is down, trakt has the film: rewatch to both, nothing skipped',
        'animeFilm',
        FILM,
        { has: ['trakt'], fail: ['anilist'] },
        [],
        true,
        FILM,
      ],
      [
        'anilist is down, trakt lacks the film: first watch to both',
        'animeFilm',
        FILM,
        { fail: ['anilist'] },
        [],
        false,
        FILM,
      ],
      [
        'anilist is down and nobody else answers: first watch, still written',
        'manga',
        ['anilist'],
        { has: ['anilist'], fail: ['anilist'] },
        [],
        false,
        ['anilist'],
      ],
      [
        'letterboxd is down beside simkl and a holder: rewatch to all three',
        'movie',
        ['simkl', 'trakt', 'letterboxd'],
        { has: ['trakt'], fail: ['letterboxd'] },
        [],
        true,
        ['simkl', 'trakt', 'letterboxd'],
      ],
    ]));
});

describe('A2: the answering trackers decide first watch vs. rewatch (reconcileLogTargets)', () => {
  test('property', () => property(['first'], 'none', checkAnswered));

  test('film ids decide what trakt and letterboxd can prove', () =>
    checkFirstRows([
      ['both film trackers have it: rewatch', 'animeFilm', FILM, { has: FILM }, [], true, FILM],
      [
        'only trakt has the film: anilist logs, trakt skips',
        'animeFilm',
        FILM,
        { has: ['trakt'] },
        ['trakt'],
        false,
        ['anilist'],
      ],
      [
        'simkl logs beside a rewatching tracker',
        'movie',
        ['simkl', 'trakt'],
        { has: ['trakt'] },
        [],
        true,
        ['simkl', 'trakt'],
      ],
      [
        'film named by trakt id only: letterboxd has nothing to ask, trakt skips',
        'movieTraktOnly',
        TL,
        { has: TL },
        ['trakt'],
        false,
        ['letterboxd'],
      ],
      [
        'film named by tmdb id only: both have it, rewatch',
        'movieTmdbOnly',
        TL,
        { has: TL },
        [],
        true,
        TL,
      ],
      [
        'film named by imdb id only: letterboxd has nothing to ask, trakt skips',
        'movieImdbOnly',
        TL,
        { has: TL },
        ['trakt'],
        false,
        ['letterboxd'],
      ],
      [
        'film that no id names on trakt: trakt lacks it, letterboxd skips',
        'movieOther',
        TL,
        { has: TL },
        ['letterboxd'],
        false,
        ['trakt'],
      ],
    ]));

  test('the anilist list status decides if it has the watch', () =>
    checkFirstRows([
      [
        'a completed film list and trakt: rewatch',
        'animeFilm',
        FILM,
        { has: FILM, shape: 0 },
        [],
        true,
        FILM,
      ],
      [
        'a repeating film list and trakt: rewatch',
        'animeFilm',
        FILM,
        { has: FILM, shape: 1 },
        [],
        true,
        FILM,
      ],
      [
        'a planned film list lacks the watch',
        'animeFilm',
        FILM,
        { has: ['trakt'], shape: 1 },
        ['trakt'],
        false,
        ['anilist'],
      ],
      [
        'a started film list lacks the watch',
        'animeFilm',
        FILM,
        { has: ['trakt'], shape: 2 },
        ['trakt'],
        false,
        ['anilist'],
      ],
      [
        'a completed entry list has the watch',
        'animeOnly',
        LIST,
        { has: ['anilist'], shape: 0 },
        [],
        true,
        ['anilist', 'simkl'],
      ],
      [
        'an entry list caught up exactly has the watch',
        'animeOnly',
        LIST,
        { has: ['anilist'], shape: 1 },
        [],
        true,
        ['anilist', 'simkl'],
      ],
      [
        'an entry list that is ahead has the watch',
        'animeOnly',
        LIST,
        { has: ['anilist'], shape: 2 },
        [],
        true,
        ['anilist', 'simkl'],
      ],
      [
        'a planned entry list lacks the watch',
        'animeOnly',
        LIST,
        { shape: 1 },
        [],
        false,
        ['anilist', 'simkl'],
      ],
      [
        'an entry list one episode behind lacks the watch',
        'animeOnly',
        LIST,
        { shape: 2 },
        [],
        false,
        ['anilist', 'simkl'],
      ],
      [
        'a series caught up on anilist and trakt: rewatch',
        'animeSeries',
        LIST,
        { has: ['anilist', 'trakt'], shape: 1 },
        [],
        true,
        LIST,
      ],
      [
        'a series behind on anilist, trakt has it: trakt skips',
        'animeSeries',
        LIST,
        { has: ['trakt'], shape: 2 },
        ['trakt'],
        false,
        ['anilist', 'simkl'],
      ],
    ]));

  test('a missing id or episode shape leaves a tracker nothing to ask', () =>
    checkFirstRows([
      [
        'a book volume on anilist is silent beside a hardcover that lacks it',
        'bookVolume',
        ['anilist', 'hardcover'],
        { has: ['anilist'] },
        [],
        false,
        ['anilist', 'hardcover'],
      ],
      [
        'a show with no trakt id cannot prove a watch: serializd skips',
        'tvNoTrakt',
        TV,
        { has: TV },
        ['serializd'],
        false,
        ['trakt'],
      ],
      [
        'a show with no tmdb id: serializd has nothing to ask, trakt skips',
        'tvNoTmdb',
        TV,
        { has: TV },
        ['trakt'],
        false,
        ['serializd'],
      ],
      [
        'an anime with no anilist id: anilist has nothing to ask, trakt skips',
        'animeNoAnilist',
        ['anilist', 'trakt'],
        { has: ['anilist', 'trakt'] },
        ['trakt'],
        false,
        ['anilist'],
      ],
      ['one singular episode that both have: rewatch', 'tvSingle', TV, { has: TV }, [], true, TV],
      [
        'an empty batch falls back to the singular episode',
        'tvEmptyBatch',
        TV,
        { has: ['trakt'] },
        ['trakt'],
        false,
        ['serializd'],
      ],
    ]));
});

describe('A3: a retry keeps its round, skips what landed and re-sends only on proof (logReadProvesAbsence)', () => {
  test('property', () => property(['retry'], 'free', checkRetry));

  type RetryRow = [
    name: string,
    item: ItemName,
    connected: P[],
    opts: Opts,
    skipped: P[],
    sent: P[],
  ];
  const retryRows: RetryRow[] = [
    [
      'a rewatch round is retried: sent to both',
      'animeFilm',
      FILM,
      { has: FILM, plain: FILM, rewatch: true },
      [],
      FILM,
    ],
    [
      'trakt landed before the retry: it skips, anilist is sent',
      'animeFilm',
      FILM,
      { has: ['trakt'], plain: FILM },
      ['trakt'],
      ['anilist'],
    ],
    [
      'trakt got no answer and still lacks the film: sent again',
      'animeFilm',
      FILM,
      { unanswered: ['trakt'], plain: ['anilist'] },
      [],
      FILM,
    ],
    [
      'letterboxd got no answer and shows nothing: not sent again',
      'movie',
      ['letterboxd', 'trakt'],
      { unanswered: ['letterboxd'], plain: ['trakt'] },
      [],
      ['trakt'],
    ],
    [
      'simkl never left the device: sent',
      'movie',
      ['simkl', 'trakt'],
      { unsent: ['simkl'], plain: ['trakt'] },
      [],
      ['simkl', 'trakt'],
    ],
    [
      'simkl failed with a definite error: not sent again',
      'movie',
      ['simkl', 'trakt'],
      { plain: ['simkl', 'trakt'] },
      [],
      ['trakt'],
    ],
    [
      'a show with no trakt id is in unsent: sent',
      'tvNoTrakt',
      TV,
      { unsent: ['trakt'], plain: ['serializd'] },
      [],
      TV,
    ],
    [
      'a show with no trakt id is not in unsent: not sent, serializd skips',
      'tvNoTrakt',
      TV,
      { has: ['serializd'], plain: TV },
      ['serializd'],
      [],
    ],
    [
      'an entry list landed before the retry: it skips',
      'animeOnly',
      ['anilist'],
      { has: ['anilist'], shape: 1, plain: ['anilist'] },
      ['anilist'],
      [],
    ],
    [
      'an entry list one episode behind after an unanswered send: sent again',
      'animeOnly',
      ['anilist'],
      { shape: 2, unanswered: ['anilist'] },
      [],
      ['anilist'],
    ],
    [
      'a film list landed before the retry: anilist skips, trakt is sent',
      'animeFilm',
      FILM,
      { has: ['anilist'], shape: 1, plain: FILM },
      ['anilist'],
      ['trakt'],
    ],
    [
      'a film that no id names landed on letterboxd only: trakt is sent',
      'movieOther',
      TL,
      { has: TL, plain: TL },
      ['letterboxd'],
      ['trakt'],
    ],
    [
      'a film that one id names landed on trakt: it skips',
      'movieImdbOnly',
      ['trakt'],
      { has: ['trakt'], plain: ['trakt'] },
      ['trakt'],
      [],
    ],
    [
      'an empty batch falls back to the singular episode: both skip',
      'tvEmptyBatch',
      TV,
      { has: TV, plain: TV },
      TV,
      [],
    ],
  ];
  test('a retry skips what landed and re-sends only what may not have', async () => {
    for (const [name, item, connected, opts, skipped, sent] of retryRows) {
      const seen = await run({ item, connected, kind: 'retry', ...opts });
      expect({
        name,
        rewatch: seen.rewatch,
        skipped: sorted(seen.skipped),
        sent: sorted(seen.sent),
      }).toEqual({
        name,
        rewatch: opts.rewatch ?? false,
        skipped: sorted(skipped),
        sent: sorted(sent),
      });
    }
  });
});

describe('A4: a replay does not write a target whose read failed, and lists it as unread', () => {
  test('property', () => property(['replay'], 'some', checkReplay));

  test('anilist is down during a replay: anilist is unread, trakt is sent or skipped', async () => {
    const sentRun = await run({
      kind: 'replay',
      item: 'animeFilm',
      connected: FILM,
      fail: ['anilist'],
      unsent: ['anilist'],
      plain: ['trakt'],
    });
    expect(sentRun.unread).toEqual(['anilist']);
    expect(sentRun.sent).toEqual(['trakt']);

    const seen = await run({
      kind: 'replay',
      item: 'animeFilm',
      connected: FILM,
      has: ['trakt'],
      fail: ['anilist'],
      unsent: FILM,
    });
    expect(seen.skipped).toEqual(['trakt']);
    expect(seen.unread).toEqual(['anilist']);
    expect(seen.sent).toEqual([]);
  });
});

describe('A5: each target ends with exactly one entry across skipped and the write outcomes (README "Log once")', () => {
  test('property', () => property(['first', 'retry', 'replay'], 'free', checkTargets));

  test('targets follow the item type and platform, and a skip gets no outcome', async () => {
    const skip = await run({ item: 'animeFilm', connected: FILM, has: ['trakt'] });
    expect(sorted(skip.targets)).toEqual(sorted(FILM));
    expect(skip.skipped).toEqual(['trakt']);
    expect(skip.outcomes).toEqual(['anilist']);

    const book = await run({ item: 'bookVolume', connected: [...PROVIDERS] });
    expect(sorted(book.targets)).toEqual(['anilist', 'hardcover']);
    expect(entriesOf(book)).toEqual(['anilist', 'hardcover']);

    const web = await run({ item: 'movie', platform: 'web', connected: TL });
    expect(web.targets).toEqual(['trakt']);
    expect(entriesOf(web)).toEqual(['trakt']);

    const replay = await run({
      kind: 'replay',
      item: 'animeFilm',
      connected: FILM,
      fail: ['anilist'],
      unsent: FILM,
    });
    expect(sorted(replay.targets)).toEqual(sorted(FILM));
    expect(entriesOf(replay)).toEqual(sorted(FILM));
  });
});

describe('calibration: each law check fails on a corrupted run', () => {
  const cases: [string, (seen: Seen, plan: Plan) => void, Scene, (seen: Seen) => void][] = [
    [
      'a tracker whose read failed is dropped from the write set',
      checkFirst,
      { item: 'animeFilm', connected: FILM, fail: ['anilist'] },
      (seen) => {
        seen.writeTargets = seen.writeTargets.filter((tracker) => tracker !== 'anilist');
      },
    ],
    [
      'a catch-up logged as a rewatch',
      checkAnswered,
      { item: 'animeFilm', connected: FILM, has: ['trakt'] },
      (seen) => {
        seen.rewatch = true;
      },
    ],
    [
      'an unanswered Letterboxd write is sent again',
      checkRetry,
      {
        kind: 'retry',
        item: 'movie',
        connected: ['letterboxd', 'trakt'],
        unanswered: ['letterboxd'],
        plain: ['trakt'],
      },
      (seen) => {
        seen.sent.push('letterboxd');
      },
    ],
    [
      'a replay writes the target whose read failed',
      checkReplay,
      {
        kind: 'replay',
        item: 'animeFilm',
        connected: FILM,
        fail: ['anilist'],
        unsent: ['anilist'],
        plain: ['trakt'],
      },
      (seen) => {
        seen.sent.push('anilist');
      },
    ],
    [
      'a skipped target also gets an outcome',
      checkTargets,
      { item: 'animeFilm', connected: FILM, has: ['trakt'] },
      (seen) => {
        seen.outcomes.push(seen.skipped[0]!);
      },
    ],
  ];
  test('every law check throws on its corruption', async () => {
    for (const [name, check, scene, corrupt] of cases) {
      const plan = planOfScene(scene);
      const seen = await drive(plan);
      check(seen, plan);
      corrupt(seen);
      let threw = false;
      try {
        check(seen, plan);
      } catch {
        threw = true;
      }
      expect({ name, threw }).toEqual({ name, threw: true });
    }
  });
});
